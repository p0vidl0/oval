# GitHub workflow (oval)

Замена связки Jira + GitLab MR: **Issues**, **PR**, **Project**, без внешнего трекера.

## Цикл

1. **Issue** — баг или фича ([шаблоны](../../.github/ISSUE_TEMPLATE/)). Номер **#N** — идентификатор задачи.
2. **Ветка** — только формат `issue-<N>-<kebab-slug>`, например `issue-42-fix-checkout`.
   - `gh issue develop N --checkout` создаёт ветку из issue (приведи имя к формату, если CLI дал другое).
3. Разработка; перед push локально: `pnpm run task -- validate` (+ integration при смене БД/API).
4. **Push** → **Pull request** в `master`. В описании: `Closes #N` ([шаблон PR](../../.github/PULL_REQUEST_TEMPLATE.md)).
5. **CI** на PR ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)): `unit` (`validate-full`) и `integration` параллельно.
6. Зелёный CI → **Merge**; GitHub удаляет head-ветку (включи *Automatically delete head branches* в настройках репо).
7. **Деплой** только с `master` ([`deploy-vps.yml`](../../.github/workflows/deploy-vps.yml)): образ в GHCR + VPS. Тесты на push в `master` не дублируются — gate только на PR + branch protection.

## GitHub Project

Доска **oval** (user project, привязан к репо): поле **Status** — `Todo` | `In Progress` | `Done`.

- Создание и защита ветки: [`scripts/github/configure-repo.sh`](../../scripts/github/configure-repo.sh).
- После первого запуска скрипта открой доску и добавь **Board**-вид с группировкой по **Status**.
- В *Workflows* проекта (UI): например, item linked to PR → **In Progress**; PR merged → **Done**.

Добавить issue в проект: сайдбар issue → Projects, или `gh project item-add`.

## Branch protection (`master`)

Скрипт включает:

- merge только через **pull request**;
- обязательные checks **`unit`** и **`integration`** (workflow **CI**);
- **strict**: ветка PR должна быть актуальна относительно `master`;
- **enforce admins** — без обхода с правами admin.

Прямой push в `master` после настройки недоступен.

### Первое включение

1. Дождись зелёного CI на PR, где уже есть `ci.yml` (чтобы checks появились в репозитории).
2. Запусти из корня репо:

```bash
chmod +x scripts/github/configure-repo.sh
./scripts/github/configure-repo.sh
```

Если GitHub отклонит имена checks, посмотри точные имена в PR → Checks и поправь массив в скрипте (`unit` / `integration` или `CI / unit`).

Токен `gh`: `gh auth refresh -s repo,project`.

## Настройки репо (UI)

- **Settings → General → Pull Requests**: *Automatically delete head branches*; *Allow auto-merge* — по желанию.
- **Issues** и **Projects** включены.

## Связь с тестами

См. раздел CI в [`testing.md`](testing.md).