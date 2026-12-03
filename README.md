# 🎮 Discord Game Notifier

> Бот, который следит, кто во что играет на Discord-сервере, и показывает
> **живой дашборд в Telegram** + управляется через **веб-панель** и **десктопное приложение**.

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-18+-339933?logo=nodedotjs&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white" alt="discord.js">
  <img src="https://img.shields.io/badge/Telegram_Bot_API-fetch-2CA5E0?logo=telegram&logoColor=white" alt="Telegram">
  <img src="https://img.shields.io/badge/Electron-desktop_app-47848F?logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="License">
  <img src="https://img.shields.io/badge/platform-Windows-lightgrey" alt="Platform">
</p>

<p align="center">
  <img src="docs/screenshots/telegram-dashboard.png" width="360" alt="Дашборд в Telegram">
  &nbsp;
  <img src="docs/screenshots/web-panel.png" width="360" alt="Веб-панель">
</p>

---

## 📚 Содержание

- [Возможности](#-возможности)
- [Как это работает](#-как-это-работает)
- [Быстрый старт](#-быстрый-старт)
- [Панель управления](#-панель-управления)
- [Конфигурация](#-конфигурация)
- [Структура проекта](#-структура-проекта)
- [Сборка EXE (Electron)](#-сборка-exe-electron)
- [Раздать друзьям](#-раздать-друзьям)
- [Решение проблем](#-решение-проблем)
- [Дорожная карта](#-дорожная-карта)
- [Безопасность](#-безопасность)
- [Лицензия](#-лицензия)

---

## ✨ Возможности

| | Функция | Описание |
|---|---|---|
| 📊 | **Живой дашборд в Telegram** | Одно сообщение-список обновляется на месте — без спама |
| 🟢 | **Статусы пользователей** | В сети / не активен / не беспокоить / офлайн |
| 🎮 | **Детект игр** | Через Discord Rich Presence (кто во что играет) |
| 🔥 | **Оповещения о сквадах** | «3 человека играют в Dota 2» — настраиваемый порог |
| 🔄 | **Авто-пересоздание дашборда** | При старте бота и при сборе сквада |
| 🖥 | **Веб-панель управления** | `http://localhost:8080` — настройки без терминала |
| 📦 | **Десктопное приложение** | Сборка в `GameBotPanel.exe` через Electron |
| 🔑 | **Мультипользовательский** | Каждый вводит свои токены прямо в панели |
| 💾 | **Сохранение настроек** | Всё хранится в `config.json` и переживает перезапуск |

---

## 🏗 Как это работает

```mermaid
flowchart LR
    A[Discord API] -->|presence update| B(index.js\nбот + веб-сервер)
    B -->|editMessage / sendMessage| C[Telegram\nдашборд]
    B <-->|настройки / состояние| D[Веб-панель\nlocalhost:8080]
    E[Electron окно\nGameBotPanel.exe] --> D
    B -->|логи| F[bot.log / панель]
```

1. Бот подписан на событие `presenceUpdate` Discord
2. Любое изменение статуса/игры обновляет внутреннее состояние
3. Дашборд в Telegram **редактируется на месте** (не спамит сообщениями)
4. Веб-панель показывает то же состояние и позволяет менять настройки на лету

---

## 🚀 Быстрый старт

### Требования

- [Node.js](https://nodejs.org/) 18+
- Аккаунты Discord и Telegram

### 1. Установка

```bash
git clone https://github.com/ТВОЙ_НИК/discord-game-notifier.git
cd discord-game-notifier
npm install
```

### 2. Создай ботов

<details>
<summary><b>📘 Discord-бот (разверни)</b></summary>

1. [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**
2. Вкладка **Bot** → **Reset Token** → скопируй токен
3. Там же включи **Privileged Gateway Intents**:
   - ✅ Presence Intent
   - ✅ Server Members Intent
4. Вкладка **OAuth2 → URL Generator** → галка `bot` → открой ссылку и добавь бота на сервер

</details>

<details>
<summary><b>📗 Telegram-бот (разверни)</b></summary>

1. Напиши [@BotFather](https://t.me/BotFather) → `/newbot` → скопируй токен
2. Напиши своему боту любое сообщение
3. Открой в браузере:
   ```
   https://api.telegram.org/bot<ТГ_ТОКЕН>/getUpdates
   ```
4. Скопируй число из `"chat": { "id": ... }` — это твой **chat ID**

</details>

### 3. Запуск

```bash
node index.js        # просто бот
npm run app          # бот + окно Electron
```

### 4. Подключение

Открой **http://localhost:8080** → карточка **«🔑 Подключение»** →
вставь Discord-токен, Telegram-токен и chat ID → **«💾 Сохранить и переподключить»**.

Готово — дашборд придёт в Telegram! 🎉

> 💡 Альтернатива: можно положить токены в `.env`
> (`DISCORD_TOKEN=`, `TELEGRAM_TOKEN=`, `TELEGRAM_CHAT_ID=`) — панель их подхватит.

---

## 🖥 Панель управления

Открывается на `http://localhost:8080` (только локально, из интернета недоступна).

- **🔑 Подключение** — токены Discord/Telegram и chat ID (маскируются при показе)
- **📊 Пользователи** — живой список со статусами; галочка «показывать» скрывает человека из дашборда
- **⚙️ Функции** — оповещения о событиях, сквады и их порог, удаление старого дашборда, пересоздание, остановка бота
- **🚫 Игнорируемые активности** — например, Spotify или YouTube
- **📜 Логи** — последние 100 строк логов бота в реальном времени

---

## ⚙️ Конфигурация

Все настройки хранятся в `config.json` (создаётся автоматически):

| Ключ | По умолчанию | Описание |
|---|---|---|
| `discordToken` | `""` | Токен Discord-бота (приоритет над `.env`) |
| `telegramToken` | `""` | Токен Telegram-бота |
| `telegramChatId` | `""` | Куда слать дашборд |
| `watchedUsers` | `[]` | Список ID для слежки (`[]` = все) |
| `hiddenUsers` | `[]` | ID, скрытые из дашборда |
| `ignoredActivities` | `["Spotify","YouTube"]` | Активности, не считающиеся игрой |
| `groupNotifyCount` | `3` | Порог оповещения о скваде |
| `groupNotifyEnabled` | `true` | Включить оповещения о сквадах |
| `sendEventMessages` | `false` | Дублировать события отдельными сообщениями |
| `deleteOldOnStart` | `true` | Удалять старый дашборд при запуске |
| `webPort` | `8080` | Порт веб-панели |

---

## 📁 Структура проекта

```
discord-game-notifier/
├── index.js            # бот + веб-сервер панели
├── desktop.js          # Electron-обёртка (окно приложения)
├── page.html           # интерфейс веб-панели
├── package.json        # зависимости и скрипты
├── config.json         # настройки (создаётся сам) ⚠ не коммитить
├── dashboard.json      # ID сообщения дашборда (создаётся сам)
├── .env                # токены (опционально)      ⚠ не коммитить
├── build/
│   └── icon.ico        # иконка для EXE
└── docs/
    └── screenshots/    # скриншоты для README
```

---

## 📦 Сборка EXE (Electron)

```bash
npm install -D electron electron-builder
npm run app      # тест окна без сборки
npm run dist     # сборка → dist/GameBotPanel.exe
```

Положи готовый `GameBotPanel.exe` **в папку проекта** (рядом с `index.js`) и запускай двойным кликом:
окно само поднимет бота и откроет панель. Закрыл окно — бот остановился.

> 📌 Portable-exe определяет папку проекта через `PORTABLE_EXECUTABLE_DIR`,
> поэтому exe должен лежать рядом с файлами бота.

---

## 🎁 Раздать друзьям

Проект мультипользовательский: каждый вводит **свои** токены в панели.

Что отдать другу:
```
index.js  desktop.js  page.html  package.json  ИНСТРУКЦИЯ.txt
```
(без `config.json`, `.env`, `node_modules`)

Друг у себя: `npm install` → `npm run app` → вводит свои токены в панели → пользуется.

---

## 🛠 Решение проблем

<details>
<summary><b>Частые ошибки (разверни)</b></summary>

| Симптом | Причина | Решение |
|---|---|---|
| `Used disallowed intents` | Не включены Privileged Intents | Developer Portal → Bot → включить Presence + Server Members |
| Бот не видит игру | Выключена активность в Discord | Настройки Discord → Конфиденциальность активности → включить |
| Игра не определяется | Discord не распознал игру | Настройки → Зарегистрированные игры → добавить вручную |
| `TOKEN_INVALID` | Неверный токен | Пересоздать токен, ввести заново в панели |
| Панель не открывается | Порт занят / бот не запущен | Закрыть другие копии бота; проверить `bot.log` |
| Пустое окно EXE | Exe лежит не в папке проекта | Перенести exe рядом с `index.js` |
| `chat not found` | Неверный chat ID | Написать боту в ТГ, взять ID из `getUpdates` |

Логи для диагностики: `bot.log`, `bot-error.log`, `electron.log` — лежат рядом с программой.

</details>

---

## 🗺 Дорожная карта

- [x] Живой дашборд в Telegram
- [x] Оповещения о сквадах
- [x] Веб-панель управления
- [x] Десктопное EXE-приложение
- [x] Ввод токенов через панель
- [ ] Статистика игрового времени
- [ ] Тихие часы (без уведомлений ночью)
- [ ] Команды в Telegram (`/status`, `/whois`)
- [ ] Telegram Mini App интерфейс
- [ ] База данных истории активностей

---

## 🔒 Безопасность

- Токены — это пароли. **Никому их не передавай** и не коммить в git
- Файлы `.env` и `config.json` добавлены в `.gitignore`
- Веб-панель слушает только `127.0.0.1` — извне недоступна
- Если токен засветился публично — отзови его (`@BotFather → /revoke`, Discord Portal → Reset Token)

---

## 📄 Лицензия

[MIT](LICENSE) — используй, меняй, делись свободно.

---

<p align="center">
  Сделано с ❤️ и Node.js
</p>