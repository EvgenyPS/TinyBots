# Контракт — модули, репо, стек, контракт файлов (к §2, §3.2, §1)
Полная версия: ../ARCH.md. Стек, который уже в дереве: Node 20 LTS + TS strict, Hono, Vite+React, zod, yaml. Git-вкладка читает GitHub через `fetch` и `GITHUB_TOKEN`, без Octokit. chokidar и SSE, подмешивание секретов из `.env` в конфиг и блокировка одного писателя — позже, сейчас этого нет.

## Структура репо (уточнение §3.2, npm workspaces)
- `packages/schema/` — zod-схемы config/task/status/merge_request/outbox/sync_manifest; из них генерится `schema/*.json`. Один источник типов для server и web.
- `server/`: `config` (yaml; мастер и подмешивание `.env` — позже) · `store` (data_dir, атомарная запись tmp+rename с повтором rename при EPERM/EBUSY; блокировка одного писателя и chokidar→SSE — позже) · `tasks` · `merge` (автомат) · `briefs` (шаблоны ≤8 строк, grokbot://) · `sync` (бандлы) · `git` · `files` (дерево/граф, только allowlist путей) · `api` (`/api/*`, в том числе `/api/brief`; SSE `/api/events` — позже).
- `web/` — v6 в компонентах. TanStack Query и инвалидация по SSE — позже. `demo/`, `docs/`, `skill/` — как в §3.2.
- БД нет, только файлы data_dir.

## Контракт файлов (data_dir)
`tasks/<task_id>.yaml` — пишет главный бот:
`id, project, chat, assignee, goal, inputs[] (пути/SHA/PR), output, done_when, out_of_scope, reply_limit, due, status(new|working|review|done|blocked), updated_at` — поля = формат задачи ревизора (≤ 8 строк).
Необязательная бронь `lease: { holder, until }`. `holder` — id бота, `until` — ISO с зоной. Старая карточка без `lease` валидна. Истечение `until` само не ставит `status: done`. TTL хода — `TASK_LEASE_TTL_MS`, 15 минут. Чужой непросроченный `lease` — отказ, модель не вызывается, счётчик пробуждений не растёт. Записка `state: done` снимает бронь сразу, и только у бота, который её держит. Чужая действующая бронь этой записью не снимается. `status` задачи в `done` сама не переводится.
`chats/<bot_id>/<project_id>/<chat_id>.json` — переписка пульта с этим ботом в этом чате. Не больше 100 сообщений. Ход по задаче этот файл в запрос модели не подставляет. В него пишется только ответ, который прошёл схему сдачи. Ответ вне схемы в чат не попадает. Прежний `chats/<bot_id>.json` не читается и не удаляется.
`status/<bot_id>.json` — пишет только бот-исполнитель (отчёт по протоколу тимлида):
`task_id, state(working|blocked|done), links[], verified, not_done, risks? (необяз., идёт в окно мержа), question_to_owner, updated_at` — поля = формат сдачи ревизора (≤ 6 строк).
Ход по задаче просит у модели тот же объект как OpenAI `response_format` `json_schema` (`status_report`). Свободный текст допустим только в строковых полях, не вместо `state`. Ответ вне схемы — отказ до записи чата и до `writeNote`: владелец видит «Ответ не прошёл схему сдачи. Записка не записана, ход в чат не попал.» Это не успех с пустой запиской. Если провайдер отвечает 400 или 422 на `response_format`, ход один раз повторяется без поля и проверяется локально. Чат пульта схему сдачи не навязывает.
`data_dir/index/<project_id>.json` — кэш карты символов. Через инструменты проекта не читается. В клиентский API сырой индекс не отдаётся.
`merge_requests/<project>-<pr>.json` — пишет главный: `project, pr_url, head_sha, tasks[], checks(green|red), summary(≤3 строки), state, history[{state,at,by,why}]` (модель §4.4 + head_sha).
`outbox/` — пишет только лаунчер:
- `decisions/<project>-<pr>.json`: `action(approved|rejected|revert), head_sha, by(owner), at`. Решение привязано к head_sha: новый пуш делает его недействительным.
- `queue/<task_id>.yaml`: черновик задачи от владельца.
- `feedback/<id>.json`: отзыв по результату.
Все файлы: `schema_version`, `updated_at` (ISO с зоной). Невалидный файл — ошибка на карточке, сервер не падает.

## Автомат мержа (сведён с §4.5, единый вариант)
`draft → awaiting_owner → (changes_requested → awaiting_owner …) → approved → delivered → merging → merged`.
Другие исходы: `→ rejected` · `merging → merge_failed → awaiting_owner` · `merged → reverted`.
Отличие от §4.5 одно — состояние `delivered` («решение доставлено на бокс», §1 «отправлено, не доставлено»): лаунчер ставит `approved`, `delivered` ставит только главный после синка, `merge_executor` стартует только из `delivered`. Если `head_sha` изменился после `approved` → обратно в `awaiting_owner`. Каждый переход в `history[{state,at,by,why}]`. В срезе этапа 2 живого главного нет: `POST /api/sync/apply` на демо проводит доставку и исполнителя подряд. Бандл `box-to-pc.tgz` по-прежнему не собирается.

## Синк бокс ↔ ПК (меньше одобрений)
По одному бандлу в каждую сторону: `box-to-pc.tgz` (tasks, status, merge_requests) и `pc-to-box.tgz` (outbox) с `sync_manifest.json` (path, sha256, updated_at). Это 2 операции на ПК вместо N. Распаковку делает лаунчер/скрипт, не перезаписывая файлы чужого писателя.

## Закрытый канал ключей (0.3.0)
Метаданные лежат в `data_dir/secrets/keys/<NAME>.json`. Значения в файле нет: оно только в хранилище ОС, сервис `tinybots`, учётная запись — `NAME`. Журнал вызовов — `data_dir/secrets/journal.jsonl` (имя, хост, метод, статус; значения нет).

`NAME` — `^[A-Z][A-Z0-9_]{0,63}$`.

```json
{
  "schema_version": 1,
  "updated_at": "2026-11-26T12:00:00.000Z",
  "name": "PARTNER",
  "description": "ключ партнёра",
  "header": "Authorization: Bearer",
  "body": false,
  "allow": [{ "host": "example.com", "methods": ["GET"] }],
  "bots": ["nora"]
}
```

`header` — имя заголовка или `Имя: префикс`. `body` по умолчанию `false`. `allow[].host` — точный хост в punycode, без `*.`. `methods` — GET, HEAD, POST, PUT, PATCH, DELETE. `bots` — id ботов, которым видна ссылка `{{secret:NAME}}`. GET `/api/secrets` добавляет поле `set` (boolean) и не добавляет значение. Удаления файла и связки в API нет.

`POST /api/secrets/check` (0.3.5) принимает только `{ "name": "DEEPSEEK_API_KEY" }`, `QWEN_API_KEY` или `XAI_API_KEY`, и CSRF. Другое имя и лишний `base_url` в теле — отказ: чужое имя 400 `{ "ok": false, "code": "unsupported" }` (имя в ответ не попадает), лишнее поле — 422 `{ "ok": false, "error": "invalid" }` без эха. Без CSRF — 403.

Сервер сам берёт сохранённый ключ и делает `GET {base_url}/models` только на https-адрес пресета этого имени (`https://api.deepseek.com`, `https://dashscope.aliyuncs.com/compatible-mode/v1`, `https://api.x.ai/v1`). Ключ уходит одним заголовком `Authorization`. Редирект не следуем (`redirect: error`). Частный, loopback и link-local адрес после DNS — отказ до запроса, ключ не отправляется. Таймаут 6 с. Одно имя — не больше 6 проверок в минуту.

Ответ при живом списке: `{ "ok": true, "source": "live", "models": ["deepseek-flash"] }`. Клиенту уходят только строки id (не длиннее 128 символов, не больше 64 штук). Тело ошибки провайдера не пробрасывается. Если ключ принят, а списка нет: `{ "ok": true, "source": "fallback", "models": [] }` — мастер показывает запасной список. Иначе `{ "ok": false, "code": "missing" | "unsupported" | "not_https" | "redirect" | "private" | "unauthorized" | "network" | "timeout" | "rate_limited" }`. Значения ключа в ответе и в журнале нет.

У своего API-бота два необязательных поля. Нет их — старый конфиг проходит:

- `context_limit` — целое число токенов, по умолчанию 65536 (64K), не больше 2 000 000. Сервер при сборке запроса ещё режет до потолка модели (неизвестная модель — 64K). Системный промпт и последний ход не выкидываются.
- `capabilities` — `{ "text": true, "image_input": false, "video_input": false }`. Вложения этой версией не отправляются.

Маска не собирает ключ, разрезанный разделителями. Не ловятся `w-J-a-…`, JSON-массив из отдельных символов и куски короче 8 символов через `|`. Это ограничение маски, код его не обходит.

## Аватар бота (0.3.2)

У бота два необязательных поля рядом со старым `avatar` (путь к своей картинке, как раньше):

- `avatarId` — один из `sunny berry mint grape sky ember ocean plum kitty bunny ghost robo`.
- `avatarColor` — один из `violet pink coral orange yellow green teal blue lilac slate`.

Нет полей — аватара нет. `avatarColor` без смысла «свой цвет персонажа» не пишется. Чужой id или цвет схема отвергает и у Grok-бота, и у своего API-бота.

В `GET /api/launcher` у каждого бота два поля: `avatar_id` и `avatar_color`. Нет значения в конфиге — `null`. Имена те же 12 и 10, схема не менялась.

`POST /api/chat` по-прежнему один JSON после всего хода, не поток токенов. Если в ходе были инструменты, в успешном теле есть `tools`: массив имён в порядке вызовов. Пустой список не пишется, старое тело без инструментов не меняется. Отдельного канала событий нет.

## Инструменты папки (0.3.6)

`list_dir`, `read_file`, `search`, `list_symbols` доступны при `read` и `propose`. `propose_patch` — только при `propose`. Отдельного `read_range` нет.

`read_file`: `path`, необязательные `offset_line` (с 1), `max_lines` (не больше `READ_LINES_MAX`, 2000) и `if_sha256` (64 hex). Файл больше `READ_FILE_MAX` (256 КиБ) — отказ. Срез больше `READ_CALL_MAX` (64 КиБ) или строк больше потолка — отказ, без тихой обрезки. Успех: `path`, `text`, `lines` (длина среза), `sha256` всего файла, `total_lines`. Бинарник: `{ ok: true, binary: true }`, байтов в ответе нет. В одном ходе `{ ok: true, unchanged: true, path, sha256, lines, since_call }` — только если запрошенный диапазон уже целиком ушёл в ответ `read_file` при том же sha256. Другой диапазон или частичное пересечение отдаются целиком. Сверка по байтам, не по mtime. `if_sha256` без такого `read_file` тело не прячет: хеш из `list_symbols` сам по себе короткий ответ не даёт.

`list_symbols`: относительный `path` файла или каталога (`""` и `"."` — корень). Ответ — карта, не тело: путь, sha256, число строк, символы `{ kind, name, line }` (`function`, `class`, `type`, `export`). Разбираются `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`. Прочий текст входит в карту с пустым списком. Бинарник в каталоге пропускается, прямой путь — отказ без байтов. Потолок `SYMBOL_FILES_MAX` 200 файлов и `SYMBOL_BYTES_MAX` 64 КиБ на ответ. Сверх потолка — отказ.

Чтение и индекс идут через ту же песочницу, что `read_file`: путь после `realpath`, отказ вне корня, симлинк, hardlink, UNC, `\\?\`, `\\.`, ADS, имена устройств, denylist, `.git`, каталог данных.

## Чтение CI после git-apply (0.3.6)

Успешный `apply` в режиме git не пушит ветку и не двигает ссылку. По уже записанному sha коммита ветки `tinybots/proposal-<id>` сервер сначала проверяет, что коммит есть на GitHub. Ответ 404 — check-runs и статусы не читаются, `ci.status: unknown`, `ci.detail`: «CI: коммит не запушен». Если коммит есть, читаются check-runs и статусы. Запросы к GitHub идут только на `https://api.github.com`, с `redirect: error`. Другой `GITHUB_API_BASE` и репозиторий с `..` в сегменте запрос не получают. Токен тот же, только на чтение: `repo` и `repo:status` считаются записью и проверки не читаются. Нет токена, права не подтверждены, сеть, 401 или pending до таймаута — `ci.status: unknown`, не зелёный. Применённое предложение не откатывается. Красная проверка не переводит `applied` в `conflict` (такого перехода нет): остаётся `applied`, `ci.status: failed`, `ci.detail` вроде `упала: build`. Зелёный — `passed` и «проверки прошли». Пул: `CI_POLL_ATTEMPTS` 6, пауза `CI_POLL_INTERVAL_MS` 10 с, общий потолок `CI_POLL_TIMEOUT_MS` 60 с. Токен в json предложения, в чат, в журнал и клиенту не попадает. Карточка показывает «CI: зелёный», «CI: красный» или фразу «CI нет данных» / «не проверялся», без сырого ответа GitHub.

## Безопасность
Только 127.0.0.1; проверка Host/Origin (DNS rebinding) и CSRF-токен на запись. `data_dir` и файл конфига — внутри репозитория, без `..` и внешней ссылки. Папка проекта (`source.files.path`) может быть вне лаунчера. Секреты только из .env или хранилища ОС, в API и логи не попадают; gitleaks в pre-commit и CI. Карточка закрытого ключа не читается из `config.yaml`.

## CI
tsc strict, eslint, vitest (схемы, автомат, атомарная запись, манифест), Playwright на demo, LICENSE/NOTICE, gitleaks; матрица windows-latest + ubuntu-latest.

## Порядок PR
1 каркас+CI+LICENSE/NOTICE+demo · 2 schema · 3 config/store (SSE — позже) · 4 web v6 только чтение · 5 tasks+briefs · 6 merge+outbox · 7 sync · 8 git/files · 9 мастер и пустые состояния · 10 skill + docs.

## Вопросы владельцу
Нет.
