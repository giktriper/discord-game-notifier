const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const fs = require('fs');

const PORT = 8080;
let win = null;
let bot = null;
let installingDeps = false;

function projectDir() {
  if (!app.isPackaged) return __dirname;
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  return path.dirname(process.execPath);
}

function elog(line) {
  try {
    fs.appendFileSync(
      path.join(projectDir(), 'electron.log'),
      new Date().toISOString() + ' ' + line + '\n'
    );
  } catch {}
  console.log(line);
}

function showPage(html) {
  if (!win || win.isDestroyed()) return;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

function hasRuntimeDeps(dir) {
  const discordOk = fs.existsSync(path.join(dir, 'node_modules', 'discord.js', 'package.json'));
  const dotenvOk = fs.existsSync(path.join(dir, 'node_modules', 'dotenv', 'package.json'));
  return discordOk && dotenvOk;
}

function installDependencies(dir) {
  return new Promise((resolve) => {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      elog('DEPS ERROR: package.json не найден в ' + dir);
      return resolve({ ok: false, reason: 'Не найден package.json рядом с GameWatch.' });
    }

    const command = 'npm install --omit=dev --no-audit --no-fund';
    elog('DEPS MISSING -> запускаю через shell: ' + command);

    const child = spawn(command, {
      cwd: dir,
      env: Object.assign({}, process.env, { BOT_CWD: dir }),
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: true,
      windowsHide: true,
    });

    let lastLine = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const appendLog = (chunk, prefix) => {
      const text = String(chunk || '');
      for (const line of text.split(/\r?\n/)) {
        const clean = line.trim();
        if (!clean) continue;
        lastLine = clean;
        elog(prefix + ' ' + clean);
      }
    };

    child.stdout.on('data', (d) => appendLog(d, '[npm]'));
    child.stderr.on('data', (d) => appendLog(d, '[npm-err]'));

    child.on('error', (err) => {
      elog('NPM SPAWN ERROR: ' + err.message);
      finish({ ok: false, reason: 'Не найден npm/Node.js в системе (' + err.message + ').' });
    });

    child.on('close', (code) => {
      elog('NPM CLOSE code=' + code);
      if (code === 0 && hasRuntimeDeps(dir)) {
        elog('DEPS OK: зависимости установлены');
        finish({ ok: true });
      } else {
        finish({
          ok: false,
          reason: 'npm завершился с кодом ' + code + (lastLine ? ': ' + lastLine : ''),
        });
      }
    });
  });
}

function startBot(dir) {
  const hasIndex = fs.existsSync(path.join(dir, 'index.js'));
  const hasPage = fs.existsSync(path.join(dir, 'page.html'));

  elog('projectDir = ' + dir);
  elog('files: index.js=' + hasIndex + ', page.html=' + hasPage + ', deps=' + hasRuntimeDeps(dir));

  if (!hasIndex || !hasPage) {
    elog('MISSING REQUIRED FILES');
    showPage(
      '<body style="background:#070a14;color:#e6e9f5;font-family:Segoe UI,sans-serif;padding:32px">' +
      '<h2>❌ Не хватает файлов проекта</h2>' +
      '<p>Убедись, что рядом с GameWatch лежат <code>index.js</code> и <code>page.html</code>.</p></body>'
    );
    return;
  }

  const out = fs.openSync(path.join(dir, 'bot.log'), 'a');
  const err = fs.openSync(path.join(dir, 'bot-error.log'), 'a');

  bot = spawn(process.platform === 'win32' ? 'node.exe' : 'node', ['index.js'], {
    cwd: dir,
    env: Object.assign({}, process.env, { BOT_CWD: dir }),
    stdio: ['ignore', out, err],
    windowsHide: true,
  });

  bot.on('error', (e) => elog('SPAWN ERROR: ' + e.message));
  bot.on('exit', (code) => {
    elog('BOT EXIT code=' + code);
    bot = null;
  });
}

function waitServer(cb, tries) {
  tries = tries || 0;
  const req = http.get({ host: '127.0.0.1', port: PORT, path: '/' }, (res) => {
    res.resume();
    elog('server ready');
    cb(true);
  });

  req.on('error', () => {
    if (tries >= 30) {
      elog('server timeout after 30s');
      return cb(false);
    }
    setTimeout(() => waitServer(cb, tries + 1), 1000);
  });
}

async function bootApp() {
  const dir = projectDir();
  elog('app ready, checking dependencies in ' + dir);

  if (!hasRuntimeDeps(dir)) {
    installingDeps = true;
    showPage(
      '<body style="background:#070a14;color:#e6e9f5;font-family:Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0;text-align:center;padding:24px">' +
      '<div><h2>📦 Установка зависимостей...</h2>' +
      '<p style="color:#8b93b0">Не найден <code>node_modules</code> (discord.js / dotenv). Скачиваю нужные пакеты, подожди немного.</p></div></body>'
    );

    const res = await installDependencies(dir);
    installingDeps = false;

    if (!res.ok) {
      showPage(
        '<body style="background:#070a14;color:#e6e9f5;font-family:Segoe UI,sans-serif;padding:32px">' +
        '<h2>❌ Не удалось установить зависимости</h2>' +
        '<p>' + res.reason + '</p>' +
        '<p>Проверь интернет и <code>electron.log</code> рядом с приложением.</p></body>'
      );
      return;
    }
  }

  showPage(
    '<body style="background:#070a14;color:#e6e9f5;font-family:Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0">' +
    '<h2>⏳ Запуск GameWatch...</h2></body>'
  );

  startBot(dir);

  waitServer((ok) => {
    if (ok) {
      win.loadURL('http://127.0.0.1:' + PORT);
    } else {
      showPage(
        '<body style="background:#070a14;color:#e6e9f5;font-family:Segoe UI,sans-serif;padding:32px">' +
        '<h2>❌ GameWatch не запустился за 30 секунд</h2>' +
        '<p>Проверь <code>electron.log</code>, <code>bot.log</code> и <code>bot-error.log</code> рядом с приложением.</p></body>'
      );
    }
  });
}

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1120,
    height: 780,
    title: 'GameWatch',
    autoHideMenuBar: true,
    backgroundColor: '#070a14',
  });

  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    elog('LOAD FAIL ' + code + ' ' + desc + ' ' + url);
  });

  bootApp();

  win.on('closed', () => {
    if (bot) {
      try { bot.kill(); } catch {}
      bot = null;
    }
    if (!installingDeps) app.quit();
  });
});