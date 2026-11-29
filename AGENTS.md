# PROJECT KNOWLEDGE BASE

**Generated:** 2026-09-07
**Commit:** see git log
**Branch:** main

## OVERVIEW

Telegram bot-diary for homework (school 10a). Node.js 22 LTS + Telegraf 4 + Sequelize 6 + SQLite, Docker Compose. Single admin manages weekly schedule + bell times; all users add/view homework, Moscow timezone (Europe/Moscow) hardcoded.

## STRUCTURE

```
./
├── src/index.js           # bootstrap: DB + user_events retention + bot.launch
├── src/config/            # bot (Telegraf), database (Sequelize/sqlite)
├── src/models/            # 10 models: Schedule, Homework, Setting, LessonTime, Class, Track, Subgroup, User, UserEvent, UserProfile
├── src/services/          # 5 сервисов: scheduleService, LessonTimeService, classService, trackService, subgroupService (DB boundary)
├── src/handlers/          # commands.js — all reply/callback handlers
├── src/scenes/            # 4 WizardScene: addHomework, addHomeworkOnDate, manageSchedule, selectProfile
│   └── helpers/           # manageScheduleHelpers — 37 exports: handlers/domain helpers, parseBellInput, prompts
├── src/utils/             # pure logic: 27 modules (moscowTime, homeworkView, deepLinks, etc.) + colocated tests
├── src/middleware/        # 4 файла: isAdmin, lazyOnboarding, userTelemetry, resetSceneOnStart
├── scripts/               # export-db, import-db, seed-10a-multiprofile (seed-10a-schedule — legacy), check-boot
├── tests/                 # unit + integration + e2e (jest, coverage gate in CI)
├── data/                  # db.sqlite (volume sqlite_data)
└── docker-compose.yml     # single service `bot`, restart unless-stopped
```

## WHERE TO LOOK

| Task                           | Location                                                                                 | Notes                                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add homework flow              | `src/scenes/addHomeworkScene.js`                                                         | 3-step wizard: subject → findNextLesson → content                                                                                                   |
| Manage schedule / bells        | `src/scenes/manageScheduleScene.js` + `src/scenes/helpers/manageScheduleHelpers.js`      | add/edit/delete/view + edit_bells                                                                                                                   |
| Schedule CRUD / subject search | `src/services/scheduleService.js`                                                        | `findBySubjectNormalized`, `isSlotTaken`, sanitize                                                                                                  |
| Bell times CRUD                | `src/services/LessonTimeService.js`                                                      | `getBellScheduleMap()`, `upsert` 1-10                                                                                                               |
| "Current lesson" resolution    | `src/utils/lessonResolver.js` + `src/utils/lessonFormatter.js`                           | Moscow time → status: lesson/break/before/after                                                                                                     |
| Moscow wall-clock              | `src/utils/moscowTime.js`                                                                | `Intl.DateTimeFormat` Europe/Moscow, `parseHHMM`, `isTimeBetween`                                                                                   |
| Subject matching               | `src/utils/subjectNormalizer.js`                                                         | NFKC, lower, ё→е, collapse spaces, strip `.,;:!?`, firstToken fallback                                                                              |
| Room / lesson validation       | `src/utils/scheduleValidator.js`, `src/utils/lessonTimeValidator.js`                     | `parseLessonInput`, `validateTimeRange`                                                                                                             |
| Homework visibility toggle     | `src/utils/settings.js` + `src/models/Setting.js`                                        | `personal` vs `shared` via `Setting` key                                                                                                            |
| Weekly/ завтра formatting      | `src/utils/scheduleUtils.js`, `src/utils/scheduleFormatter.js`, `src/utils/dateUtils.js` | `getHomeworkForDate/Week/UpcomingDays`, `formatWeeklySchedule`                                                                                      |
| Homework HTML views            | `src/utils/homeworkView.js` + `src/utils/html.js`                                        | `buildDay/Week/AllChunks`, `escapeHtml`, `splitHtmlSafe`; 4000-char chunks, `пусто` empty state                                                     |
| Deep links «? — добавить»      | `src/utils/deepLinks.js` + `src/scenes/addHomeworkOnDateScene.js`                        | `hwadd_<scheduleId>_<YYYY-MM-DD>`, validation, `startPresetHomework`; `/start` resets wizard first                                                  |
| DB init + broken-schema fix    | `src/config/database.js`                                                                 | detects legacy uniques, repairs table, `sequelize.sync()` + manual column/index migrations                                                          |
| Keyboards                      | `src/utils/keyboards.js`                                                                 | `buildMainMenuKeyboard`, `cancelKeyboard`, `backKeyboard`, `backToMenuKeyboard`, `adminBackKeyboard`, `homeworkCancelKeyboard`, `adminMainKeyboard` |
| Retention cleanup              | `src/utils/cleanup.js`                                                                   | boot: `cleanupOldUserEvents` (14 дней) + daily job; `cleanupOldHomeworks` — только вручную                                                          |
| Seed 10 bells                  | `src/utils/seedLessonTimes.js`                                                           | creates only missing lesson numbers; never overwrites existing                                                                                      |
| Docker / prod                  | `docker-compose.yml`, `Dockerfile`                                                       | SQLite-only, volume `sqlite_data:/app/data`                                                                                                         |

## CODE MAP

| Symbol                           | Type        | Location                            | Role                                                                                              |
| -------------------------------- | ----------- | ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| `startBot`                       | fn          | `src/index.js`                      | DB connect → sync → user_events retention → bot.launch, SIGINT/SIGTERM                            |
| `bot`                            | Telegraf    | `src/config/bot.js`                 | `Telegraf(BOT_TOKEN)` + `session()` middleware                                                    |
| `sequelize`                      | Sequelize   | `src/config/database.js`            | `dialect:sqlite`, `pool max:1`, `testConnection`/`syncDatabase`                                   |
| `Schedule`                       | Model       | `src/models/Schedule.js`            | `dayOfWeek 0-6`, `lessonNumber 1-10`, `subjectName`, `room?`, unique `(dayOfWeek,lessonNumber)`   |
| `Homework`                       | Model       | `src/models/Homework.js`            | `userId BIGINT`, `scheduleId`, `date DATEONLY`, `content TEXT`, idx on `[userId,date,scheduleId]` |
| `LessonTime`                     | Model       | `src/models/LessonTime.js`          | PK `lessonNumber 1-10`, `startTime`/`endTime` HH:MM, validate `end>start`                         |
| `Setting`                        | Model       | `src/models/Setting.js`             | KV `key`/`value` — homework visibility                                                            |
| `scheduleService`                | service     | `src/services/scheduleService.js`   | CRUD + `findBySubjectNormalized` (subjectsMatch), sanitizers                                      |
| `LessonTimeService`              | service     | `src/services/LessonTimeService.js` | `findAllOrdered`, `getBellScheduleMap()`                                                          |
| `handleStart/handleHelp/...`     | handlers    | `src/handlers/commands.js`          | 25 exported handlers, admin-gated via `isAdmin(ctx)`                                              |
| `handleHomeworkAll`              | handler     | `src/handlers/commands.js`          | `Все ДЗ` today..+13, pages of 8 via `homework_all:<offset>`; profile/visibility via strict reads  |
| `buildHistoryChunks`             | fn          | `src/utils/history.js`              | compact HTML history, single-date header, `продолжение`, tag-safe chunking                        |
| `resolveCurrentLesson`           | fn          | `src/utils/lessonResolver.js:19`    | core: `now` (flex) + `scheduleRows` + `bellMap` → `{status, nextLesson,…}`                        |
| `formatCurrentLessonMessage`     | fn          | `src/utils/lessonFormatter.js`      | renders lesson/break/before/after, room fallback `не указан`                                      |
| `normalizeSubject/subjectsMatch` | fns         | `src/utils/subjectNormalizer.js`    | Cyrillic-safe, firstToken fallback                                                                |
| `getMoscowNow/parseHHMM`         | fns         | `src/utils/moscowTime.js`           | Intl-based, midnight 24→0 fix                                                                     |
| `isAdmin`                        | fn          | `src/middleware/isAdmin.js`         | `ADMIN_ID.trim()`, пустой → false, `ctx.from.id.toString()`; fail-closed                          |
| `addHomeworkScene`               | WizardScene | `src/scenes/addHomeworkScene.js`    | `addHomework` 3 steps                                                                             |
| `manageScheduleScene`            | WizardScene | `src/scenes/manageScheduleScene.js` | `manageSchedule` 3 steps, delegates to helpers                                                    |
| `seedLessonTimes`                | fn          | `src/utils/seedLessonTimes.js:21`   | creates only missing lesson numbers; never overwrites existing                                    |

## CONVENTIONS

- **Language:** CommonJS `require`, JS (no TS), `/** jsdoc */` on pure utils. No ESM, no transpilation.
- **Validation throws, services throw `Error('SLOT_TAKEN'|'NOT_FOUND')`** with `.existing` attached — scenes catch by `error.message`.
- **Subject normalization everywhere:** `subjectNormalizer` used in `scheduleService.findBySubjectNormalized` and `scheduleUtils.findNextLesson`. Never raw `===`.
- **Room: `'-'` or empty → `null`.** `sanitizeRoom` / `parseRoomInput` canonicalize; display `— каб. 304` or `не указан`.
- **Moscow time isolated:** only `utils/moscowTime.js` touches `Europe/Moscow`; elsewhere use `getMoscowNow()` / `getMoscowDayOfWeek()`. `dateUtils.getDayOfWeek` is local-TZ fallback, not for current-lesson.
- **Error handling:** `console.error` + user-facing reply `❌ … Попробуйте позже.`; never swallow.
- **Схема — sync, данные — ledger:** `sequelize.sync()` + ручные column/index-миграции в `config/database.js`; одноразовые миграции данных — `scripts/data-migrations/*.js` через таблицу-леджер `data_migrations` (каждая в транзакции, применённые пропускаются).
- **Wizard state:** `ctx.wizard.state.action` drives step 3 dispatch (`add`, `add_room`, `edit`, `edit_room`, `delete`, `edit_bells_*`). `pending` / `pendingEdit` hold parsed lesson.
- **Bell parsing:** `manageScheduleHelpers.parseBellInput` normalizes `–/—` → `-`, splits `-` or space.

## ANTI-PATTERNS (THIS PROJECT)

- **Never `docker compose down -v`** — deletes `sqlite_data` volume. Use `down` (no `-v`) + `up -d --build`.
- **Never add Postgres deps** — SQLite-only since `refactor` commit. No `pg`, no `docker-compose.sqlite.yml` (deleted).
- **Do not use `as any` / `@ts-ignore`** — project is plain JS with `eslint:recommended`; suppressions hide real bugs.
- **Do not query schedules with raw `WHERE subjectName = ?`** — always via `subjectsMatch` / `findBySubjectNormalized` (Cyrillic case + firstToken).
- **Do not touch `Europe/Moscow` outside `moscowTime.js`.** Use its helpers; host TZ may be UTC.
- **Do not create indexes on single `dayOfWeek`/`lessonNumber` UNIQUE** — breaks multi-day schedule; only composite `unique_lesson_per_audience` (+ normalized `unique_lesson_per_audience_norm`).
- **Do not add homework without `findNextLesson` resolution** — homework requires valid `scheduleId`.

## UNIQUE STYLES

- Cyrillic comments throughout, emojis in replies (`📚`, `🏫`, `🔔`, `✅/❌`), Russian UI strings.
- `eslint.config.js`: `no-unused-vars` warn with `^_` ignore, `no-empty allowEmptyCatch:false`, `prefer-const warn`, `no-var error`; `complexity`/`max-lines-per-function` warn (12/80) for src+scripts; ignores `node_modules/** data/** coverage/** .omo/**`.
- `.editorconfig`: `indent_size 2`, `end_of_line lf`, `charset utf-8`, `max_line_length 120`, `[*.md] trim_trailing_whitespace false`.
- `.prettierrc`: `semi true singleQuote true trailingComma none printWidth 120 tabWidth 2`.
- Bell defaults rooted in photo schedule: 1 08:30-09:15 … 10 17:25-18:10, break 15 min after lesson 7.

## COMMANDS

```bash
npm start              # node src/index.js (prod, sync + launch)
npm run dev            # nodemon src/index.js
npm run lint           # eslint src scripts tests
npm run format         # prettier --write .
npm run format:check   # prettier --check . (CI gate, no writes)
npm test               # jest --coverage=false
npm run test:coverage  # jest --coverage (порог 45/38/50/45: statements/branches/functions/lines)
npm run test:watch     # jest --watch
npm run check-boot     # smoke-check схемы + строгий syncDatabase()===true; без --db — temp-SQLite в os.tmpdir() (удаляется), --db — только явная копия, не прод-том
npm run seed:10a       # идемпотентный сид расписания 10а
npm run export-db      # node scripts/export-db.js > backup.json
npm run import-db      # node scripts/import-db.js --yes < backup.json (дампы с users/userEvents → ещё --allow-user-wipe)

docker compose up -d --build   # build + start (preserves sqlite_data)
docker compose logs bot        # debug restart loops / permission errors
docker compose down            # stop (no -v!)
```

## NOTES

- Env: `BOT_TOKEN` (required, throws if missing), `ADMIN_ID` (trim + string compare), `SQLITE_PATH` default `/app/data/db.sqlite` or `./data/db.sqlite`, `NODE_ENV` toggles Sequelize logging.
- `ADMIN_ID` may be string/number; `isAdmin` делает `trim()`, пустой/отсутствующий → false (fail-closed), сравнивает `ctx.from.id.toString()`. Only admin sees `⚙️ Управление расписанием` and `👥 Режим`.
- **Strict boot contract:** `syncDatabase()` → `true` только при полностью успешном основном пути; `startBot` запускает бота только при `synced === true`, иначе `logger.error` + `process.exit(1)`. `false`/`undefined` — отказ. `check-boot` проверяет оба прогона на временной БД.
- **check-boot safety:** без `--db` скрипт всегда берёт свежую SQLite в `os.tmpdir()` и удаляет её в `finally` (вместе с `-wal`/`-shm`/`p0-backup`; `--keep` сохраняет). `SQLITE_PATH` не читается — в Docker там прод-том. `--db <путь>` — только явная копия; никогда не указывать на `data/db.sqlite` / `/app/data/db.sqlite`.
- `logger.safeError(err)` → только `{name, code, message}`; SQL/`SQLITE_`/`parameters`/`stack` маскируются в `database error`, message обрезается до 200 символов. `logger.error/warn` нормализуют Error-аргументы автоматически и заменяют SQL-подобные строки на `database error`; произвольные строки без признаков SQL передаются как есть — за них отвечает вызывающий код.
- Gotcha: `Schedule.sync()` auto-repair recreates table if old `UNIQUE(dayOfWeek)` / `UNIQUE(lessonNumber)` detected; backs up rows deduplicated by `dayOfWeek-lessonNumber`.
- Gotcha: `lessonResolver` has schedule-aware `firstScheduled`/`lastScheduled` — `before`/`after` boundaries use scheduled lessons, not pure bell range.
- Gotcha: `Homework` date is `DATEONLY` string `YYYY-MM-DD`; `cleanupOldHomeworks` больше не вызывается на boot (только вручную), на boot чистится `user_events` старше 14 дней; в `user_events` пишутся только команды и ошибки.
- Gotcha: `scripts/seed-10a-schedule.js` — legacy (фильтр tech profile T, 10a); для мультипрофиля используйте `scripts/seed-10a-multiprofile.js` (`npm run seed:10a`).
- Coverage baseline (fresh all-source, Node 22): statements 60.29, branches 50.93, functions 67.28, lines 60.88; gate 45/38/50/45.
