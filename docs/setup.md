# Установка и развёртывание

## 1. Создайте свою копию

Нажмите **Use this template**, создайте приватный репозиторий GitHub и клонируйте его. Рабочая ветка называется main. Для плагина и команд управления доступом нужны Windows, настольный Obsidian 1.7.0 или новее, Node.js 22.24.0, Git и GitHub CLI. Один раз откройте своё хранилище в Obsidian, чтобы он создал каталог .obsidian.

Из корня клона в PowerShell:

~~~powershell
npm.cmd ci
npm.cmd ci --prefix quartz-site
npm.cmd install --global cf@1.0.0
gh auth login
cf.cmd auth login
~~~

## 2. Укажите свою папку и свой портал

| Файл и поле | Значение |
| --- | --- |
| portal.json → githubRepository | Владелец и имя вашего приватного репозитория, например example/notes-portal. Должно совпадать с origin. |
| portal.json → workerName | Имя Worker в вашем аккаунте Cloudflare, например notes-portal. |
| portal.json → siteUrl | HTTPS-адрес Worker без подпути, например https://notes-portal.example.workers.dev. Поддомен workers.dev задаётся в Cloudflare. |
| publication.json → vaultFolder | Путь относительно корня хранилища, например Работа/Мой проект. |
| publication.json → home | Путь к главной заметке относительно папки проекта, например Главная.md. |

Поля files и folders и файл publication-state.json обновляются при публикации. Демо-заметки, которых нет в вашей папке, удалятся из снимка. Скрипт включает обычные вложенные файлы и пропускает имена, начинающиеся с точки. Сначала проверьте план и состав публикуемых материалов.

~~~powershell
$env:VKR_OBSIDIAN_DIR = ""  # Впишите абсолютный путь к папке проекта
node scripts/sync.mjs publish
node scripts/sync.mjs publish --apply
npm.cmd test
npm.cmd run build
~~~

Проверьте git status и сохраните изменения portal.json, publication.json, publication-state.json и content/ коммитом в своём приватном репозитории. Отправьте его в main. Общий заголовок сайта задаётся в quartz-site/quartz.config.yaml.

## 3. Разверните сайт и настройте доступ

В GitHub создайте fine-grained токен для своего репозитория с правами чтения и записи **Contents**, **Issues** и **Pull requests**. В Cloudflare включите поддомен workers.dev. Затем выполните:

~~~powershell
.\scripts\accounts.ps1 -Action ConnectGitHub
.\scripts\accounts.ps1 -Action Show
$portal = Get-Content -Raw portal.json | ConvertFrom-Json
.\scripts\accounts.ps1 -Action Verify -SiteUrl $portal.siteUrl
~~~

Первая команда запросит токен, сгенерирует пароли и развернёт текущую сборку public/. Вторая покажет сгенерированные логины и пароли локально. Проверьте, что главная и прямые ссылки требуют входа, а после входа открывается нужная заметка.

Создайте Cloudflare API-токен с правом развёртывания Worker в своём аккаунте. Следующая команда запишет CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID и VKR_DEPLOY_ENABLED в GitHub и запустит workflow. Если ваш Cloudflare CLI видит больше одного аккаунта, задайте эти значения вручную в **Settings → Secrets and variables → Actions**. Для VKR_DEPLOY_ENABLED укажите 1.

~~~powershell
.\scripts\accounts.ps1 -Action ConnectCi
.\scripts\manage-accounts.ps1 setup-sessions
gh workflow run site.yml
~~~

setup-sessions сохраняет ключ на компьютере автора и добавляет секрет VKR_SESSIONS_ADMIN в GitHub Actions. Следующий выпуск передаёт ключ Worker. Проверьте задачи build и deploy во вкладке Actions. Автоматическое развёртывание включается для приватного репозитория и ветки main.

## 4. Установите плагин

~~~powershell
$vault = ""  # Впишите абсолютный путь к корню хранилища Obsidian
.\scripts\install-obsidian.ps1 -Vault $vault
~~~

Включите **Obsidian-Outsource** в сторонних плагинах и откройте панель автора с боковой ленты. Установщик записывает путь к клону в локальный data.json. Если переместили клон, повторите установку из нового места. После изменения настроек перезагрузите плагин.

Откройте предпросмотр публикации. От имени тестового читателя оставьте замечание и предложите правку. В панели автора проверьте обе записи, откройте сравнение и вкладку сессий. См. [инструкцию по работе](operations.md).
