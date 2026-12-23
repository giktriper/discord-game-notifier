const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');
const { Client, GatewayIntentBits } = require('discord.js');

// Базовая папка проекта: если запущено из Electron через BOT_CWD — берём её, иначе текущую
const BASE_DIR = process.env.BOT_CWD || process.cwd();
const filePath = (name) => path.join(BASE_DIR, name);

require('dotenv').config({ path: filePath('.env') });

const CONFIG_FILE = filePath('config.json');
const STATE_FILE = filePath('dashboard.json');
const PAGE_FILE = filePath('page.html');
const STATS_FILE = filePath('stats.json');
const AUTOSTART_NAME = 'GameWatch';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

const DEFAULT_CONFIG = {
  discordToken: '', telegramToken: '', telegramChatId: '',
  watchedUsers: [], hiddenUsers: [],
  ignoredActivities: ['Spotify', 'YouTube'],
  groupNotifyCount: 3, groupNotifyEnabled: true,
  sendEventMessages: false, deleteOldOnStart: true, statsEnabled: true,
  quietHoursEnabled: false, quietFrom: '23:00', quietTo: '09:00',
  webPort: 8080,
};

function loadConfig() {
  try { return Object.assign({}, DEFAULT_CONFIG, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))); }
  catch { return Object.assign({}, DEFAULT_CONFIG); }
}
let config = loadConfig();
function saveConfig() { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2)); }

function discordToken() { return config.discordToken || process.env.DISCORD_TOKEN || ''; }
function telegramToken() { return config.telegramToken || process.env.TELEGRAM_TOKEN || ''; }
function telegramChatId() { return config.telegramChatId || process.env.TELEGRAM_CHAT_ID || ''; }
function maskToken(t) { return t ? t.slice(0, 6) + '••••••' + t.slice(-4) : '(не задан)'; }

const logs = [];
function log() {
  const line = Array.from(arguments).join(' ');
  logs.push(line); if (logs.length > 200) logs.shift();
  console.log(line);
}

const usersState = new Map();
const notifiedGroups = new Set();
let dashboardMessageId = null, updateScheduled = false, updateOffset = 0;
let botRunning = true, client = null, botStarted = false, lastTickAt = Date.now();
let autostartCache = { supported: process.platform === 'win32', enabled: false };

/* ── тихие часы ── */
function parseHM(s, def) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return def;
  return Math.min(23, +m[1]) * 60 + Math.min(59, +m[2]);
}
function isQuietHour() {
  if (!config.quietHoursEnabled) return false;
  const n = new Date(), cur = n.getHours() * 60 + n.getMinutes();
  const from = parseHM(config.quietFrom, 1380), to = parseHM(config.quietTo, 540);
  if (from === to) return false;
  return from < to ? (cur >= from && cur < to) : (cur >= from || cur < to);
}

/* ── статистика ── */
function loadStats() {
  try { const s = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')); return { daily: s.daily || {}, totals: s.totals || {} }; }
  catch { return { daily: {}, totals: {} }; }
}
let stats = loadStats();
function saveStats() { try { fs.writeFileSync(STATS_FILE, JSON.stringify(stats)); } catch (e) { log('⚠ stats save:', e.message); } }
function dayKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function statsUser(id, username) {
  if (!stats.totals[id]) stats.totals[id] = { username: username || id, games: {}, online: 0, sessions: 0, lastPlayed: null };
  const t = stats.totals[id]; if (username) t.username = username; return t;
}
function statsDay(id) {
  const k = dayKey(new Date());
  if (!stats.daily[k]) stats.daily[k] = {};
  if (!stats.daily[k][id]) stats.daily[k][id] = { games: {}, online: 0, sessions: 0 };
  return stats.daily[k][id];
}
function pruneStats() { const ks = Object.keys(stats.daily).sort(); while (ks.length > 90) delete stats.daily[ks.shift()]; }
function statsTick() {
  const now = Date.now(); let el = Math.round((now - lastTickAt) / 1000); lastTickAt = now;
  if (!config.statsEnabled || el <= 0) return;
  if (el > 120) el = 60;
  for (const u of usersState.values()) {
    const t = statsUser(u.id, u.username), d = statsDay(u.id);
    if (u.status !== 'offline') { t.online += el; d.online += el; }
    if (u.game) { t.games[u.game] = (t.games[u.game] || 0) + el; d.games[u.game] = (d.games[u.game] || 0) + el; t.lastPlayed = now; }
  }
  pruneStats(); saveStats();
}
function statsSession(id, username) {
  if (!config.statsEnabled) return;
  const t = statsUser(id, username), d = statsDay(id);
  t.sessions += 1; d.sessions += 1; t.lastPlayed = Date.now();
}
function fmtDur(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h > 0 ? h + 'ч ' + String(m).padStart(2, '0') + 'м' : m + 'м';
}
function aggregate(period) {
  const days = period === 'today' ? 1 : period === '7d' ? 7 : period === '30d' ? 30 : 0;
  const pu = new Map(), pg = new Map();
  function add(id, username, games, online, sessions) {
    let u = pu.get(id);
    if (!u) { u = { id, username, played: 0, online: 0, sessions: 0, games: {} }; pu.set(id, u); }
    u.online += online || 0; u.sessions += sessions || 0;
    for (const [g, s] of Object.entries(games || {})) {
      u.games[g] = (u.games[g] || 0) + s; u.played += s;
      let gg = pg.get(g); if (!gg) { gg = { game: g, seconds: 0, players: 0 }; pg.set(g, gg); }
      gg.seconds += s;
    }
  }
  if (days === 0) { for (const [id, t] of Object.entries(stats.totals)) add(id, t.username, t.games, t.online, t.sessions); }
  else {
    for (let i = 0; i < days; i++) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const day = stats.daily[dayKey(d)]; if (!day) continue;
      for (const [id, e] of Object.entries(day)) { const t = stats.totals[id]; add(id, t ? t.username : id, e.games, e.online, e.sessions); }
    }
  }
  for (const u of pu.values()) for (const g of Object.keys(u.games)) { const gg = pg.get(g); if (gg && u.games[g] > 0) gg.players += 1; }
  const users = [...pu.values()].map(u => {
    let tg = null, ts = 0;
    for (const [g, s] of Object.entries(u.games)) if (s > ts) { tg = g; ts = s; }
    return { id: u.id, username: u.username, played: u.played, online: u.online, sessions: u.sessions, topGame: tg, topGameSec: ts };
  }).sort((a, b) => b.played - a.played);
  return { users, games: [...pg.values()].sort((a, b) => b.seconds - a.seconds) };
}

/* ── telegram ── */
async function tgRequest(method, body) {
  const tt = telegramToken(); if (!tt) return null;
  try {
    const r = await fetch('https://api.telegram.org/bot' + tt + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    return await r.json();
  } catch (e) { log('[TG] сеть:', e.message); return null; }
}
const REFRESH_KEYBOARD = { inline_keyboard: [[{ text: '🔄 Обновить', callback_data: 'refresh' }]] };
function loadDashboardId() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).messageId ?? null; } catch { return null; } }
function saveDashboardId(id) { fs.writeFileSync(STATE_FILE, JSON.stringify({ messageId: id })); }
async function setTelegramMenu() {
  const r = await tgRequest('setMyCommands', { commands: [
    { command: 'status', description: 'Краткая сводка' }, { command: 'list', description: 'Список людей' },
    { command: 'games', description: 'Активные игры' }, { command: 'whois', description: 'Кто играет в игру' },
    { command: 'squads', description: 'Текущие сквады' }, { command: 'top', description: 'Топ игр за 7 дней' },
    { command: 'stats', description: 'Статистика игрока' }, { command: 'stop', description: 'Остановить бота' },
  ] });
  if (r?.ok) log('📜 Меню команд установлено');
}
async function handleTelegramCommand(raw, chatId) {
  if (!telegramChatId() || String(chatId) !== String(telegramChatId())) return;
  const args = raw.trim().split(/\s+/), cmd = args[0].toLowerCase().split('@')[0];
  let reply = '';
  switch (cmd) {
    case '/help':
      reply = '📜 Команды:\n/status — сводка\n/list — список людей\n/games — активные игры\n/whois <игра> — кто играет\n/squads — сквады\n/top — топ игр за 7 дней\n/stats <ник> — статистика\n/stop — остановить\n/start — запустить';
      break;
    case '/status': {
      const us = visibleUsers(), c = { online: 0, idle: 0, dnd: 0, offline: 0 };
      for (const u of us) c[u.status] = (c[u.status] ?? 0) + 1;
      const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      reply = '📊 Сводка · 🕐 ' + time + '\nЛюдей: ' + us.length + ' · в сети: ' + (us.length - c.offline) +
        '\n🟢 ' + c.online + ' · 🟡 ' + c.idle + ' · 🔴 ' + c.dnd + ' · ⚫ ' + c.offline +
        '\nАктивных игр: ' + getGameGroups().length + '\nБот: ' + (botRunning ? '✅ работает' : '⏹ остановлен') +
        '\nТихие часы: ' + (config.quietHoursEnabled ? (isQuietHour() ? '🔕 активны' : '😴 не активны') : 'выключены');
      break;
    }
    case '/list': reply = renderDashboard(); break;
    case '/games': {
      const g = getGameGroups().sort((a, b) => b.players.length - a.players.length);
      reply = g.length ? '🎮 Активные игры:\n' + g.map(x => '• ' + x.game + ' — ' + x.players.length + ' чел.' + (x.players.length >= config.groupNotifyCount ? ' 🔥' : '')).join('\n') : '🎮 Сейчас никто не играет';
      break;
    }
    case '/whois': {
      const q = args.slice(1).join(' ').toLowerCase();
      if (!q) { reply = '❓ /whois <игра>\nПример: /whois Dota 2'; break; }
      const f = getGameGroups().filter(g => g.game.toLowerCase().includes(q));
      reply = f.length ? f.map(g => '🎮 ' + g.game + ' (' + g.players.length + '):\n' + g.players.map(p => '• ' + p).join('\n')).join('\n\n') : '🤷 Никто не играет в «' + args.slice(1).join(' ') + '»';
      break;
    }
    case '/squads': {
      const s = getGameGroups().filter(g => g.players.length >= config.groupNotifyCount);
      reply = s.length ? '🔥 Сквады:\n' + s.map(g => '• ' + g.game + ' — ' + g.players.length + ' чел.').join('\n') : '😴 Сквадов нет';
      break;
    }
    case '/top': {
      const a = aggregate('7d');
      reply = a.games.length ? '🏆 Топ игр за 7 дней:\n' + a.games.slice(0, 10).map((g, i) => (i + 1) + '. ' + g.game + ' — ' + fmtDur(g.seconds) + ' (' + g.players + ' чел.)').join('\n') : '📊 За 7 дней никто не играл';
      break;
    }
    case '/stats': {
      const q = args.slice(1).join(' ').toLowerCase();
      if (!q) { reply = '❓ /stats <ник>\nПример: /stats cccp5'; break; }
      const u = aggregate('7d').users.find(x => x.username.toLowerCase().includes(q));
      if (!u) { reply = '🤷 Не нашёл «' + args.slice(1).join(' ') + '» за 7 дней'; break; }
      reply = '📊 ' + u.username + ' · за 7 дней\n🎮 Наиграл: ' + fmtDur(u.played) +
        (u.topGame ? '\n🏆 Топ-игра: ' + u.topGame + ' (' + fmtDur(u.topGameSec) + ')' : '') +
        '\n🟢 В сети: ' + fmtDur(u.online) + '\n🔁 Сессий: ' + u.sessions;
      const t = stats.totals[u.id];
      if (t && t.lastPlayed) reply += '\n🕐 Последний раз играл: ' + new Date(t.lastPlayed).toLocaleString('ru-RU');
      break;
    }
    case '/stop':
      if (botRunning) { await stopBotInstance(); reply = '⏹ Бот остановлен. /start — вернуть.'; } else reply = '😴 Уже остановлен';
      break;
    case '/start':
      if (!botRunning) { await startBotInstance(); reply = '▶️ Запускаю бота...'; } else reply = '✅ Уже работает. /help';
      break;
    default: reply = '🤔 Не знаю команду. /help';
  }
  await tgRequest('sendMessage', { chat_id: chatId, text: reply });
  log('📜 Команда: ' + raw);
}

/* ── автозапуск ── */
function escapeVbsString(s) { return String(s || '').replace(/"/g, '""'); }
function autostartCommand() {
  const dir = BASE_DIR, exe = filePath('GameWatch.exe');
  if (fs.existsSync(exe)) return '"' + exe + '"';
  const vbs = filePath('autostart-hidden.vbs');
  fs.writeFileSync(vbs, 'Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.CurrentDirectory = "' + escapeVbsString(dir) + '"\r\nWshShell.Run "cmd /c npm start", 0, False\r\n');
  return 'wscript.exe "' + vbs + '"';
}
function getAutostart() {
  return new Promise(res => {
    if (process.platform !== 'win32') return res({ supported: false, enabled: false });
    execFile('reg', ['query', RUN_KEY, '/v', AUTOSTART_NAME], (e, out) => res({ supported: true, enabled: !e && String(out).includes(AUTOSTART_NAME) }));
  });
}
function setAutostart(enable) {
  return new Promise(res => {
    if (process.platform !== 'win32') return res({ ok: false, error: 'Только Windows' });
    if (enable) {
      const cmd = autostartCommand();
      execFile('reg', ['add', RUN_KEY, '/v', AUTOSTART_NAME, '/t', 'REG_SZ', '/d', cmd, '/f'], e => {
        if (e) return res({ ok: false, error: e.message });
        log('🚀 Автозапуск: ' + cmd); res({ ok: true });
      });
    } else {
      execFile('reg', ['delete', RUN_KEY, '/v', AUTOSTART_NAME, '/f'], e => {
        if (e) return res({ ok: false, error: e.message });
        log('🚫 Убрано из автозапуска'); res({ ok: true });
      });
    }
  });
}

/* ── пользователи / группы ── */
function visibleUsers() { return [...usersState.values()].filter(u => !config.hiddenUsers.includes(u.id)); }
function populateFromGuilds() {
  if (!client) return 0;
  client.guilds.cache.forEach(g => g.members.cache.forEach(m => {
    if (m.user.bot || !shouldWatch(m.user.id)) return;
    usersState.set(m.user.id, { id: m.user.id, username: m.user.username, status: m.presence?.status ?? 'offline', game: getGameName(m.presence) });
  }));
  return usersState.size;
}
function getGameGroups() {
  const m = new Map();
  for (const u of visibleUsers()) { if (!u.game) continue; if (!m.has(u.game)) m.set(u.game, []); m.get(u.game).push(u.username); }
  return [...m.entries()].map(([game, players]) => ({ game, players }));
}
function checkGameGroups() {
  if (!config.groupNotifyEnabled || isQuietHour()) return false;
  const gs = getGameGroups(); let hit = false;
  for (const g of gs) if (g.players.length >= config.groupNotifyCount && !notifiedGroups.has(g.game)) { notifiedGroups.add(g.game); hit = true; sendGroupNotification(g.game, g.players); }
  for (const game of [...notifiedGroups]) { const g = gs.find(x => x.game === game); if (!g || g.players.length < config.groupNotifyCount) notifiedGroups.delete(game); }
  return hit;
}
async function sendGroupNotification(game, players) {
  const text = '🎮 Сквад собран! ' + players.length + ' человека играют в ' + game + ':\n' + players.map(p => '• ' + p).join('\n');
  await tgRequest('sendMessage', { chat_id: telegramChatId(), text });
  log('🔥 Сквад:', players.length, 'чел. в', game);
}

/* ── дашборд ── */
function statusDot(s) { return s === 'online' ? '🟢' : s === 'idle' ? '🟡' : s === 'dnd' ? '🔴' : '⚪'; }
function renderDashboard() {
  const us = visibleUsers(), order = { online: 0, idle: 1, dnd: 2, offline: 3 };
  us.sort((a, b) => (order[a.status] ?? 4) - (order[b.status] ?? 4) || a.username.localeCompare(b.username));
  const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  let text = '📊 Клиенты сети · 🕐 ' + time + '\nВ сети: ' + us.filter(u => u.status !== 'offline').length + ' из ' + us.length + '\n\n';
  for (const u of us) text += statusDot(u.status) + ' ' + u.username + (u.game ? ' — 🎮 ' + u.game : '') + '\n';
  const sq = getGameGroups().filter(s => s.players.length >= config.groupNotifyCount);
  if (sq.length) text += '\n🔥 Сквады:\n' + sq.map(s => '• ' + s.game + ' — ' + s.players.length + ' чел.').join('\n') + '\n';
  return text;
}
async function updateDashboard() {
  if (!telegramToken() || !telegramChatId()) return;
  const text = renderDashboard();
  if (dashboardMessageId !== null) {
    const r = await tgRequest('editMessageText', { chat_id: telegramChatId(), message_id: dashboardMessageId, text, reply_markup: REFRESH_KEYBOARD });
    if (r?.ok) return;
    if (r?.description?.includes('message is not modified')) return;
  }
  const r = await tgRequest('sendMessage', { chat_id: telegramChatId(), text, reply_markup: REFRESH_KEYBOARD });
  if (r?.ok) { dashboardMessageId = r.result.message_id; saveDashboardId(dashboardMessageId); }
}
async function recreateDashboard() {
  if (dashboardMessageId !== null) await tgRequest('deleteMessage', { chat_id: telegramChatId(), message_id: dashboardMessageId });
  dashboardMessageId = null;
  await updateDashboard();
}
async function tickDashboard() {
  if (!botRunning) return;
  if (isQuietHour()) { await updateDashboard(); return; }
  const hit = checkGameGroups();
  if (hit) await recreateDashboard(); else await updateDashboard();
}
function scheduleDashboardUpdate() {
  if (updateScheduled) return;
  updateScheduled = true;
  setTimeout(async () => { updateScheduled = false; await tickDashboard(); }, 1500);
}

/* ── discord client ── */
function createClient() {
  const c = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildPresences, GatewayIntentBits.GuildMembers] });
  c.on('ready', onBotReady); c.on('clientReady', onBotReady); c.on('presenceUpdate', onPresenceUpdate);
  return c;
}
async function restartDiscord() {
  log('🔄 Переподключение Discord...');
  botStarted = false; usersState.clear(); notifiedGroups.clear();
  const old = client; client = createClient();
  if (old) { try { await old.destroy(); } catch {} }
  const t = discordToken(); if (!t) { log('⚠ Токен не задан'); return; }
  client.login(t).catch(e => log('⚠ Вход:', e.message));
}
async function stopBotInstance() {
  if (!botRunning) return;
  botRunning = false; saveStats();
  log('⏹ Бот остановлен (панель и команды живут)');
  if (client) { try { await client.destroy(); } catch {} }
}
async function startBotInstance() {
  if (botRunning) return;
  const t = discordToken(); if (!t) { log('⚠ Нет Discord-токена'); return; }
  botRunning = true; botStarted = false; lastTickAt = Date.now();
  usersState.clear(); notifiedGroups.clear();
  log('▶️ Запускаю бота...');
  client = createClient();
  client.login(t).catch(e => { log('⚠ Вход:', e.message); botRunning = false; });
}

/* ── веб-панель ── */
function applyPatch(p) {
  if (typeof p.sendEventMessages === 'boolean') config.sendEventMessages = p.sendEventMessages;
  if (typeof p.deleteOldOnStart === 'boolean') config.deleteOldOnStart = p.deleteOldOnStart;
  if (typeof p.groupNotifyEnabled === 'boolean') config.groupNotifyEnabled = p.groupNotifyEnabled;
  if (typeof p.statsEnabled === 'boolean') config.statsEnabled = p.statsEnabled;
  if (typeof p.quietHoursEnabled === 'boolean') config.quietHoursEnabled = p.quietHoursEnabled;
  if (typeof p.quietFrom === 'string' && /^\d{1,2}:\d{2}$/.test(p.quietFrom.trim())) config.quietFrom = p.quietFrom.trim();
  if (typeof p.quietTo === 'string' && /^\d{1,2}:\d{2}$/.test(p.quietTo.trim())) config.quietTo = p.quietTo.trim();
  if (typeof p.groupNotifyCount === 'number' && p.groupNotifyCount >= 2) config.groupNotifyCount = Math.floor(p.groupNotifyCount);
  if (typeof p.addIgnored === 'string' && p.addIgnored.trim()) { const n = p.addIgnored.trim(); if (!config.ignoredActivities.includes(n)) config.ignoredActivities.push(n); }
  if (typeof p.removeIgnored === 'string') config.ignoredActivities = config.ignoredActivities.filter(x => x !== p.removeIgnored);
  if (typeof p.toggleUser === 'string') {
    const id = p.toggleUser;
    if (config.hiddenUsers.includes(id)) config.hiddenUsers = config.hiddenUsers.filter(x => x !== id);
    else config.hiddenUsers.push(id);
  }
}
function startWeb() {
  let pageHtml = '<h1>Не найден page.html</h1>';
  try { pageHtml = fs.readFileSync(PAGE_FILE, 'utf8'); } catch { log('⚠ page.html не найден в ' + BASE_DIR); }
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && url === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(pageHtml); return; }
    if (req.method === 'GET' && url === '/api/state') {
      const all = [...usersState.values()].map(u => ({ id: u.id, username: u.username, status: u.status, game: u.game, hidden: config.hiddenUsers.includes(u.id) }));
      const vis = visibleUsers();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        users: all, config, logs: logs.slice(-100),
        online: vis.filter(u => u.status !== 'offline').length, total: vis.length,
        connected: !!(client && client.user), running: botRunning,
        botTag: client && client.user ? client.user.tag : null,
        autostart: autostartCache,
        quiet: { enabled: config.quietHoursEnabled, from: config.quietFrom, to: config.quietTo, active: isQuietHour() },
        creds: { discord: maskToken(discordToken()), telegram: maskToken(telegramToken()), chatId: telegramChatId() || '(не задан)' },
      }));
      return;
    }
    if (req.method === 'GET' && url === '/api/stats') {
      const q = new URL(req.url, 'http://localhost').searchParams.get('period') || '7d';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(aggregate(['today', '7d', '30d', 'all'].includes(q) ? q : '7d')));
      return;
    }
    if (req.method === 'POST' && url === '/api/stats-reset') {
      stats = { daily: {}, totals: {} }; saveStats(); log('🗑 Статистика сброшена');
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); return;
    }
    if (req.method === 'POST' && (url === '/api/credentials' || url === '/api/autostart' || url === '/api/config')) {
      let body = ''; req.on('data', c => body += c);
      req.on('end', async () => {
        let p = {}; try { p = JSON.parse(body || '{}'); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"ok":false}'); return; }
        if (url === '/api/credentials') {
          let cd = false, ct = false;
          if (typeof p.discordToken === 'string' && p.discordToken.trim()) { config.discordToken = p.discordToken.trim(); cd = true; }
          if (typeof p.telegramToken === 'string' && p.telegramToken.trim()) { config.telegramToken = p.telegramToken.trim(); ct = true; }
          if (typeof p.telegramChatId === 'string' && p.telegramChatId.trim()) { config.telegramChatId = p.telegramChatId.trim(); ct = true; }
          saveConfig(); log('🔑 Токены обновлены');
          res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
          if (ct) { updateOffset = 0; dashboardMessageId = null; setTelegramMenu(); }
          if (cd) await restartDiscord(); else if (ct) scheduleDashboardUpdate();
          return;
        }
        if (url === '/api/autostart') {
          const r = await setAutostart(!!p.enable); autostartCache = await getAutostart();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: r.ok, error: r.error || null, autostart: autostartCache }));
          return;
        }
        applyPatch(p); saveConfig(); scheduleDashboardUpdate();
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
        if (p.recreate) await recreateDashboard();
        if (p.stop) await stopBotInstance();
        if (p.start) await startBotInstance();
      });
      return;
    }
    res.writeHead(404); res.end('Not found');
  });
  server.listen(config.webPort, '127.0.0.1', () => log('🖥 Панель: http://localhost:' + config.webPort));
  server.on('error', () => log('⚠ Порт ' + config.webPort + ' занят'));
}

function getGameName(presence) {
  if (!presence) return null;
  const g = presence.activities.find(a => a.type === 0 && !config.ignoredActivities.includes(a.name));
  return g ? g.name : null;
}
function shouldWatch(id) { return config.watchedUsers.length === 0 || config.watchedUsers.includes(id); }
async function sendEventMessage(text) {
  if (!config.sendEventMessages) return;
  if (isQuietHour()) { log('🔕 Тихие часы: событие отложено'); return; }
  await tgRequest('sendMessage', { chat_id: telegramChatId(), text });
}

async function onBotReady() {
  if (botStarted) return;
  botStarted = true; lastTickAt = Date.now();
  log('✅ Бот запущен как ' + client.user.tag);
  log('📊 Пользователей:', populateFromGuilds());
  for (const g of getGameGroups()) if (g.players.length >= config.groupNotifyCount) notifiedGroups.add(g.game);
  const oldId = loadDashboardId();
  if (config.deleteOldOnStart && oldId !== null && !isQuietHour()) {
    const r = await tgRequest('deleteMessage', { chat_id: telegramChatId(), message_id: oldId });
    log(r?.ok ? '🗑 Старый дашборд удалён' : '⚠ Старый дашборд не найден');
    dashboardMessageId = null;
  } else { dashboardMessageId = oldId; }
  await updateDashboard(); log('📊 Дашборд отправлен');
  setTimeout(async () => { if (!botRunning) return; populateFromGuilds(); await updateDashboard(); log('📊 Контрольное обновление:', usersState.size); }, 8000);
}
async function onPresenceUpdate(oldP, newP) {
  if (!newP) return;
  const user = newP.user; if (!user || user.bot || !shouldWatch(user.id)) return;
  const prev = usersState.get(user.id);
  const curr = { id: user.id, username: user.username, status: newP.status ?? 'offline', game: getGameName(newP) };
  if (curr.game && prev?.game !== curr.game) statsSession(user.id, user.username);
  usersState.set(user.id, curr);
  scheduleDashboardUpdate();
  if (!prev || prev.status !== curr.status) {
    if (curr.status === 'online' && prev?.status !== 'online') { log('🟢 ' + curr.username + ' в сети'); await sendEventMessage('🟢 ' + curr.username + ' зашёл в сеть'); }
    if (curr.status === 'offline' && prev && prev.status !== 'offline') { log('⚫ ' + curr.username + ' вышел'); await sendEventMessage('⚫ ' + curr.username + ' вышел из сети'); }
  }
  if (prev?.game !== curr.game && curr.game) { log('🎮 ' + curr.username + ' → ' + curr.game); await sendEventMessage('🎮 ' + curr.username + ' играет в ' + curr.game); }
}

async function pollLoop() {
  while (true) {
    const tt = telegramToken();
    if (!tt) { await new Promise(r => setTimeout(r, 5000)); continue; }
    try {
      const r = await fetch('https://api.telegram.org/bot' + tt + '/getUpdates?offset=' + updateOffset + '&timeout=15');
      const d = await r.json();
      if (d.ok) for (const u of d.result) {
        updateOffset = u.update_id + 1;
        if (u.callback_query?.data === 'refresh') { tgRequest('answerCallbackQuery', { callback_query_id: u.callback_query.id }); await updateDashboard(); }
        if (u.message && typeof u.message.text === 'string' && u.message.text.charAt(0) === '/') await handleTelegramCommand(u.message.text, u.message.chat && u.message.chat.id);
      }
    } catch { await new Promise(r => setTimeout(r, 5000)); }
  }
}

startWeb(); pollLoop(); setTelegramMenu();
setInterval(() => { if (!botRunning) { lastTickAt = Date.now(); return; } statsTick(); tickDashboard(); }, 60000);
process.on('exit', () => { try { saveStats(); } catch {} });
getAutostart().then(s => { autostartCache = s; if (s.supported) log('🖥 Автозапуск: ' + (s.enabled ? 'вкл' : 'выкл')); });
const startToken = discordToken();
if (startToken) { client = createClient(); client.login(startToken).catch(e => log('⚠ Вход:', e.message)); }
else log('⚠ Нет Discord-токена. Открой http://localhost:' + config.webPort);