# Telegram Бот-Дневник для Домашнего Задания

Telegram-бот для ведения домашнего задания по школьному расписанию. Node.js, SQLite, Docker Compose.

## Быстрый старт

1. Скопируйте `.env.example` в `.env` и заполните `BOT_TOKEN`, `ADMIN_ID`.
2. Скопируйте каталог аудиторий: `cp config/audience.example.json config/audience.json` (классы, треки, подгруппы; файл в `.gitignore`).
3. Запуск: `docker compose up -d --build`
4. Бот в Telegram: `/start`

Данные — в томе `sqlite_data` (файл `/app/data/db.sqlite` внутри контейнера).

## Локальная разработка и проверки

Нужен Node.js 22 LTS (см. `.nvmrc` и `engines` в `package.json`; локально совместим и с Node 24).

```bash
npm ci                 # чистая установка по package-lock.json
npm run lint           # eslint src scripts tests
npm run format:check   # prettier --check . (без записи)
npm test               # jest без сбора покрытия
npm run test:coverage  # jest + порог 45/38/50/45 (statements/branches/functions/lines)
```

Текущее свежее покрытие (all-source): statements 64.68, branches 53.58, functions 71.14, lines 65.49 — порог проходит.

Дополнительно: `npm run check-boot` — smoke-check схемы, legacy-repair и строгого контракта `syncDatabase() === true` на обоих прогонах. Без аргументов создаёт одноразовую SQLite в `os.tmpdir()` и удаляет её вместе с `-wal`/`-shm`/`p0-backup`; `SQLITE_PATH` намеренно игнорируется. `--db <путь>` — только для явной копии БД, никогда не указывайте на прод-том (`data/db.sqlite` / `/app/data/db.sqlite`); `--keep` оставляет временную БД для разбора. Также есть `npm run seed:10a` (идемпотентный сид расписания 10а).

`startBot` запускает бота только если `syncDatabase()` вернул строго `true`; `false`, `undefined` и любое другое значение → ошибка в лог и `process.exit(1)`.

Схема обновляется через `sequelize.sync()` + ручные column/index-миграции в `src/config/database.js`. Одноразовые миграции данных лежат в `scripts/data-migrations/*.js` и применяются через таблицу-леджер `data_migrations` (каждая в транзакции, уже применённые пропускаются).

## Новые возможности

### Нечувствительность к регистру и первому слову

При добавлении ДЗ предмет ищется без учёта регистра и лишних пробелов: `Русский` = `русский` = `РУССКИЙ`. Также работает первое слово: `русский язык упражнения` найдёт расписание `русский` (сравнение `нормализовать(первое_слово)`). `Ё` → `е`, `NFKC`, `  лишние   пробелы` → схлопываются.

### Кабинеты и расписание звонков

- В управлении расписанием (⚙️) после ввода предмета бот спросит кабинет: `304` или `-` чтобы пропустить. Кабинет хранится в `schedules.room` (до 20 символов) и показывается в просмотре: `1. Математика — каб. 304`.
- Звонки настраиваются отдельно: ⚙️ → `🔔 Настроить звонки` → выбор 1-10 урока → `HH:MM-HH:MM` (например `08:30-09:15`). Хранится в `lesson_times` (10 записей по умолчанию: 1:08:30-09:15, 2:09:25-10:10, 3:10:25-11:10, 4:11:20-12:05, 5:12:25-13:10, 6:13:30-14:15, 7:14:25-15:10, 8:15:25-16:10, 9:16:25-17:10, 10:17:25-18:10 — фото расписания, после 7-го перемена 15 мин), меняется админом, время — Europe/Moscow.
- Кнопка `🏫 В каком кабинете урок` (для всех) по московскому времени определяет текущий урок/перемену/до/после и выдаёт кабинет: `🏫 Сейчас 2 урок — Математика, каб. 304 (09:25–10:10)`, `☕ Перемена, следующий 3 урок — ...`, `⏰ Уроки ещё не начались`, `🎉 Уроки закончились`. Если кабинет не указан — `не указан`.

Обновление без потери данных:

```bash
docker compose up -d --build
```

> ⚠️ Никогда не используйте `docker compose down -v` — флаг `-v` удаляет том `sqlite_data` и базу.

---

## Миграция с Postgres (если сервер ещё на Postgres)

Проект переведён на SQLite-only. Если сервер ещё работает на старом `docker-compose.yml` с Postgres, перенесите данные через `backup.json` (до 11 разделов: `schedules`, `homeworks`, `lessonTimes`, `settings`, `classes`, `tracks`, `subgroups`, `users`, `userProfiles`, `userEvents` и `dataMigrations` — последний включается только при наличии таблицы-леджера; скрипты `scripts/export-db.js` / `scripts/import-db.js` уже в репозитории).

### Шаг 1 — Экспорт на старом сервере (до обновления кода)

На сервере, где ещё Postgres:

```bash
docker compose exec bot node scripts/export-db.js > backup.json
# проверьте: cat backup.json | head -20  — должен быть JSON с schedules/homeworks
```

### Шаг 2 — Обновление кода

```bash
git pull
```

После `git pull` `docker-compose.yml` уже SQLite-only, `docker-compose.sqlite.yml` удалён (legacy).

### Шаг 3 — Запуск на SQLite

```bash
docker compose up -d --build
```

Том `sqlite_data` создастся автоматически. Старый том `postgres_data` останется на диске, но больше не используется — удаляйте вручную только когда убедитесь, что миграция прошла:

```bash
# только после успешной проверки бота!
docker volume ls | grep postgres
# docker volume rm <имя_postgres_toma>
```

### Шаг 4 — Импорт

```bash
docker compose exec -T bot node scripts/import-db.js --yes --allow-user-wipe < backup.json
```

Если в дампе есть разделы `users`/`userProfiles`/`userEvents`, импорт заменяет пользовательские данные и требует явного флага `--allow-user-wipe`. Старые 3-табличные дампы (`schedules`/`homeworks` и совместимые с ними) не содержат этих разделов и импортируются без флага.

Без `--yes` скрипт только печатает, что будет импортировано, и не меняет данные. Импорт полностью заменяет расписание и домашние задания в целевой БД.

---

## Приватность и бэкапы

Телеметрия минимизирована: таблица `user_events` хранит только команды и ошибки (обычные сообщения и routine callback-нажатия не пишутся), содержимое сообщений не сохраняется, а события чистятся по ретеншну (14 дней). При этом экспорт `backup.json` может содержать персональные данные (Telegram ID, профили, историю событий) — храните бэкапы приватно, не публикуйте их и удаляйте после переноса.

Логи не содержат SQL и параметров запросов: `logger.safeError(err)` и нормализация аргументов в `logger.error/warn` маскируют Error-объекты и SQL-подобные строки (`SQLITE_`, `SELECT`/`INSERT`/`UPDATE`/`DELETE`, `parameters`, `stack`) в `database error`; `safeError` дополнительно обрезает message до 200 символов. Произвольные строки без этих признаков передаются в лог как есть — ответственность за их содержимое остаётся на вызывающем коде.

---

## Если контейнер постоянно перезапускается

1. Проверьте логи: `docker compose logs bot`
2. Если ошибка про права доступа к `/app/data`:
   ```bash
   docker compose down
   # Удалите том (данные потеряются!) — только если это новая установка
   docker volume rm tgdomashkabot_sqlite_data
   docker compose up -d --build
   ```
3. Или исправьте права вручную (если нужно сохранить данные):
   ```bash
   docker compose run --rm --user root bot chown -R nodejs:nodejs /app/data
   ```

Остановка:

```bash
docker compose down
```

---

## Переменные окружения (.env)

- `BOT_TOKEN` — токен от @BotFather
- `ADMIN_ID` — Telegram ID (например, @userinfobot)
- `NODE_ENV` — по желанию (`production` по умолчанию)
- `SQLITE_PATH` — путь к файлу внутри контейнера (по умолчанию `/app/data/db.sqlite`, уже задан в `docker-compose.yml`; переопределяйте только если меняете volume)

---

## Legacy: почему Postgres удалён

Ранее проект использовал Postgres с тонкой настройкой (`shared_buffers=16MB`, `bgwriter_delay=1000ms`, `autovacuum_naptime=15min` и т.д.), чтобы снизить фоновую нагрузку на VPS 1 vCPU/1 GB RAM. Postgres даже в простое держит фоновые процессы (bgwriter, checkpointer, autovacuum, stats collector), которые периодически просыпаются и дают заметный CPU. SQLite не держит фоновых процессов и в простое почти не тратит CPU/RAM — поэтому оставлен только SQLite. Подробности старой настройки — в истории git.

## Legacy файлы

- `docker-compose.sqlite.yml` — удалён. Теперь `docker-compose.yml` и есть SQLite-вариант. Если на сервере есть скрипты с `-f docker-compose.sqlite.yml`, замените на `docker compose up -d --build`.
