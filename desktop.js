const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const fs = require('fs');

const PORT = 8080;
let win = null;
let bot = null;

// ─── Где лежит проект? ───────────────────────────────────
function projectDir() {
  // Режим разработки (npm run app)
  if (!app.isPackaged) return __dirname;

  // PORTABLE exe: переменная с папкой, где лежит сам exe
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }

  // Обычная сборка: папка с exe
  return path.dirname(process.execPath);
}

// ─── Лог самой обёртки (electron.log) ────────────────────
function elog(line) {
  try {
    fs.appendFileSync(
      path.join(projectDir(), 'electron.log'),
      new Date().toISOString() + ' ' + line + '\n'
    );
  } catch (e) { /* не критично */ }
  console.log(line);
}

// ─── Страница-заставка ───────────────────────────────────
function showPage(html) {
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

// ─── Запуск бота ─────────────────────────────────────────
function startBot() {
  const dir = projectDir();
  elog('projectDir = ' + dir);
  elog('index.js найден: ' + fs.existsSync(path.join(dir, 'index.js')));
  elog('page.html найден: ' + fs.existsSync(path.join(dir, 'page.html')));

  const out = fs.openSync(path.join(dir, 'bot.log'), 'a');
  const err = fs.openSync(path.join(dir, 'bot-error.log'), 'a');

  bot = spawn('node', ['index.js'], {
    cwd: dir,
    stdio: ['ignore', out, err],
    windowsHide: true,
  });

  bot.on('error', (e) => elog('SPAWN ERROR: ' + e.message));
  bot.on('exit', (code) => {
    elog('BOT EXIT code=' + code);
    bot = null;
  });
}

// ─── Ожидание веб-сервера бота ───────────────────────────
function waitServer(cb, tries) {
  tries = tries || 0;
  const req = http.get({ host: '127.0.0.1', port: PORT, path: '/' }, (res) => {
    res.resume();
    elog('сервер ответил, открываю панель');
    cb(true);
  });
  req.on('error', () => {
    if (tries > 30) {
      elog('сервер не ответил за 30 секунд');
      return cb(false);
    }
    setTimeout(() => waitServer(cb, tries + 1), 1000);
  });
}

// ─── Старт ───────────────────────────────────────────────
app.whenReady().then(() => {
  elog('app ready, запускаю бота...');
  startBot();

  win = new BrowserWindow({
    width: 900,
    height: 750,
    title: 'Панель управления ботом',
    autoHideMenuBar: true,
    backgroundColor: '#1e1f22',
  });

  win.webContents.on('did-fail-load', (event, code, desc, url) => {
    elog('LOAD FAIL ' + code + ' ' + desc + ' ' + url);
  });

  showPage('<body style="background:#1e1f22;color:#fff;font-family:sans-serif"><h2>⏳ Запуск бота...</h2></body>');

  waitServer((ok) => {
    if (ok) {
      win.loadURL('http://127.0.0.1:' + PORT);
    } else {
      showPage(
        '<body style="background:#1e1f22;color:#fff;font-family:sans-serif">' +
        '<h2>❌ Бот не запустился за 30 секунд</h2>' +
        '<p>Открой рядом с программой файлы: electron.log, bot.log, bot-error.log</p></body>'
      );
    }
  });

  win.on('closed', () => {
    if (bot) bot.kill();
    app.quit();
  });
});