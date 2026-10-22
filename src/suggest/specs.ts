// Built-in command specs: subcommands and options with descriptions (en/ru).
import { l, type SpecCommand, type SpecOption } from "./types";

const o = (names: string | string[], en: string, ru: string, takesValue = false): SpecOption => ({
  name: Array.isArray(names) ? names : [names],
  description: l(en, ru),
  takesValue,
});

const c = (
  name: string,
  en: string,
  ru: string,
  extra: Partial<Omit<SpecCommand, "name" | "description">> = {},
): SpecCommand => ({ name, description: l(en, ru), ...extra });

const git = c("git", "Distributed version control", "Система контроля версий", {
  args: "none",
  subcommands: [
    c("status", "Show the working tree status", "Состояние рабочей копии", {
      options: [o(["-s", "--short"], "Short format", "Краткий формат")],
    }),
    c("add", "Add file contents to the index", "Добавить изменения в индекс", {
      options: [
        o(["-A", "--all"], "Add all changes", "Добавить все изменения"),
        o(["-p", "--patch"], "Choose hunks interactively", "Выбирать фрагменты интерактивно"),
      ],
    }),
    c("commit", "Record changes to the repository", "Зафиксировать изменения (коммит)", {
      args: "none",
      options: [
        o(["-m", "--message"], "Commit message", "Сообщение коммита", true),
        o(["-a", "--all"], "Commit all tracked changes", "Включить все отслеживаемые изменения"),
        o("--amend", "Amend the previous commit", "Исправить предыдущий коммит"),
      ],
    }),
    c("push", "Update remote refs", "Отправить коммиты на сервер", {
      args: "none",
      options: [
        o(["-u", "--set-upstream"], "Set upstream branch", "Связать с удалённой веткой"),
        o(["-f", "--force"], "Force push", "Принудительно перезаписать"),
        o("--force-with-lease", "Safer force push", "Безопасная принудительная отправка"),
        o("--tags", "Push tags", "Отправить теги"),
      ],
    }),
    c("pull", "Fetch and integrate changes", "Получить и слить изменения с сервера", {
      args: "none",
      options: [o("--rebase", "Rebase instead of merge", "Перебазировать вместо слияния")],
    }),
    c("fetch", "Download objects and refs", "Скачать изменения без слияния", {
      args: "none",
      options: [
        o("--all", "Fetch all remotes", "Со всех удалённых репозиториев"),
        o(["-p", "--prune"], "Prune deleted branches", "Удалить исчезнувшие ветки"),
      ],
    }),
    c("checkout", "Switch branches or restore files", "Переключить ветку или восстановить файлы", {
      options: [o("-b", "Create and switch to a branch", "Создать ветку и переключиться", true)],
    }),
    c("switch", "Switch branches", "Переключить ветку", {
      args: "none",
      options: [o(["-c", "--create"], "Create a new branch", "Создать новую ветку", true)],
    }),
    c("branch", "List, create or delete branches", "Список, создание и удаление веток", {
      args: "none",
      options: [
        o(["-a", "--all"], "List all branches", "Все ветки"),
        o("-d", "Delete a merged branch", "Удалить слитую ветку", true),
        o("-D", "Force delete a branch", "Принудительно удалить ветку", true),
        o(["-m", "--move"], "Rename a branch", "Переименовать ветку"),
      ],
    }),
    c("merge", "Join histories together", "Слить ветку в текущую", {
      args: "none",
      options: [
        o("--no-ff", "Always create a merge commit", "Всегда создавать коммит слияния"),
        o("--abort", "Abort the merge", "Прервать слияние"),
      ],
    }),
    c("rebase", "Reapply commits on top of another base", "Перебазировать коммиты", {
      args: "none",
      options: [
        o(["-i", "--interactive"], "Interactive rebase", "Интерактивное перебазирование"),
        o("--continue", "Continue after resolving", "Продолжить после разрешения конфликтов"),
        o("--abort", "Abort the rebase", "Прервать перебазирование"),
      ],
    }),
    c("log", "Show commit logs", "История коммитов", {
      args: "none",
      options: [
        o("--oneline", "One line per commit", "По строке на коммит"),
        o("--graph", "Draw the branch graph", "Рисовать граф веток"),
        o(["-n", "--max-count"], "Limit the number of commits", "Ограничить число коммитов", true),
        o(["-p", "--patch"], "Show diffs", "Показывать изменения"),
      ],
    }),
    c("diff", "Show changes", "Показать изменения", {
      options: [
        o(["--staged", "--cached"], "Changes in the index", "Изменения в индексе"),
        o("--stat", "Summary only", "Только сводка"),
      ],
    }),
    c("stash", "Stash away changes", "Отложить изменения", {
      args: "none",
      subcommands: [
        c("pop", "Apply and drop the latest stash", "Вернуть последние отложенные изменения", {
          args: "none",
        }),
        c("list", "List stashes", "Список отложенных изменений", { args: "none" }),
        c("apply", "Apply a stash", "Применить отложенные изменения", { args: "none" }),
        c("drop", "Drop a stash", "Удалить отложенные изменения", { args: "none" }),
      ],
    }),
    c("clone", "Clone a repository", "Клонировать репозиторий", {
      options: [o("--depth", "Shallow clone depth", "Глубина неполного клона", true)],
    }),
    c("reset", "Reset HEAD to a state", "Откатить HEAD", {
      options: [
        o("--hard", "Discard all changes", "Отбросить все изменения"),
        o("--soft", "Keep changes staged", "Оставить изменения в индексе"),
      ],
    }),
    c("restore", "Restore working tree files", "Восстановить файлы", {
      options: [o(["-S", "--staged"], "Unstage", "Убрать из индекса")],
    }),
    c("remote", "Manage remotes", "Управление удалёнными репозиториями", {
      args: "none",
      options: [o(["-v", "--verbose"], "Show URLs", "Показать адреса")],
    }),
    c("tag", "Create or list tags", "Создать или показать теги", { args: "none" }),
    c("cherry-pick", "Apply a commit", "Перенести коммит", { args: "none" }),
    c("init", "Create an empty repository", "Создать пустой репозиторий"),
    c("show", "Show an object", "Показать коммит или объект", { args: "none" }),
    c("blame", "Show who changed each line", "Кто менял каждую строку"),
  ],
});

const docker = c("docker", "Container engine", "Работа с контейнерами", {
  args: "none",
  subcommands: [
    c("ps", "List containers", "Список контейнеров", {
      args: "none",
      options: [
        o(["-a", "--all"], "Include stopped containers", "Включая остановленные"),
        o(["-q", "--quiet"], "Only IDs", "Только идентификаторы"),
      ],
    }),
    c("run", "Run a command in a new container", "Запустить новый контейнер", {
      args: "none",
      options: [
        o(["-d", "--detach"], "Run in background", "В фоне"),
        o(["-it"], "Interactive with a TTY", "Интерактивно с терминалом"),
        o("--rm", "Remove when it exits", "Удалить после завершения"),
        o(
          ["-p", "--publish"],
          "Publish a port (host:container)",
          "Пробросить порт (хост:контейнер)",
          true,
        ),
        o(["-v", "--volume"], "Mount a volume", "Подключить том", true),
        o(["-e", "--env"], "Set an environment variable", "Задать переменную окружения", true),
        o("--name", "Container name", "Имя контейнера", true),
      ],
    }),
    c("exec", "Run a command in a running container", "Выполнить команду в контейнере", {
      args: "none",
      options: [o(["-it"], "Interactive with a TTY", "Интерактивно с терминалом")],
    }),
    c("logs", "Fetch container logs", "Логи контейнера", {
      args: "none",
      options: [
        o(["-f", "--follow"], "Follow output", "Следить за выводом"),
        o("--tail", "Number of lines", "Число строк", true),
      ],
    }),
    c("images", "List images", "Список образов", { args: "none" }),
    c("pull", "Download an image", "Скачать образ", { args: "none" }),
    c("build", "Build an image", "Собрать образ", {
      args: "dir",
      options: [
        o(["-t", "--tag"], "Image name and tag", "Имя и тег образа", true),
        o(["-f", "--file"], "Dockerfile path", "Путь к Dockerfile", true),
      ],
    }),
    c("stop", "Stop containers", "Остановить контейнеры", { args: "none" }),
    c("start", "Start containers", "Запустить контейнеры", { args: "none" }),
    c("restart", "Restart containers", "Перезапустить контейнеры", { args: "none" }),
    c("rm", "Remove containers", "Удалить контейнеры", {
      args: "none",
      options: [o(["-f", "--force"], "Force removal", "Принудительно")],
    }),
    c("rmi", "Remove images", "Удалить образы", { args: "none" }),
    c("inspect", "Low-level information", "Подробная информация", { args: "none" }),
    c("stats", "Live resource usage", "Потребление ресурсов в реальном времени", { args: "none" }),
    c("system", "Manage Docker", "Управление Docker", {
      args: "none",
      subcommands: [
        c("prune", "Remove unused data", "Удалить неиспользуемые данные", {
          args: "none",
          options: [o(["-a", "--all"], "Also unused images", "Включая неиспользуемые образы")],
        }),
        c("df", "Disk usage", "Занятое место", { args: "none" }),
      ],
    }),
    c("compose", "Multi-container apps", "Многоконтейнерные приложения", {
      args: "none",
      subcommands: [
        c("up", "Create and start", "Создать и запустить", {
          args: "none",
          options: [
            o(["-d", "--detach"], "In background", "В фоне"),
            o("--build", "Build images first", "Сначала собрать образы"),
          ],
        }),
        c("down", "Stop and remove", "Остановить и удалить", { args: "none" }),
        c("logs", "Show logs", "Логи", {
          args: "none",
          options: [o(["-f", "--follow"], "Follow", "Следить")],
        }),
        c("ps", "List services", "Список сервисов", { args: "none" }),
        c("restart", "Restart services", "Перезапустить сервисы", { args: "none" }),
        c("pull", "Pull images", "Скачать образы", { args: "none" }),
      ],
    }),
  ],
});

const kubectl = c("kubectl", "Kubernetes CLI", "Управление Kubernetes", {
  args: "none",
  subcommands: [
    c("get", "Display resources", "Показать ресурсы", {
      args: "none",
      options: [
        o(["-n", "--namespace"], "Namespace", "Пространство имён", true),
        o(["-A", "--all-namespaces"], "All namespaces", "Все пространства имён"),
        o(
          ["-o", "--output"],
          "Output format (wide, yaml, json)",
          "Формат вывода (wide, yaml, json)",
          true,
        ),
        o(["-w", "--watch"], "Watch for changes", "Следить за изменениями"),
      ],
    }),
    c("describe", "Show details", "Подробности о ресурсе", { args: "none" }),
    c("logs", "Print container logs", "Логи контейнера", {
      args: "none",
      options: [
        o(["-f", "--follow"], "Follow", "Следить"),
        o("--tail", "Lines", "Число строк", true),
        o(["-c", "--container"], "Container", "Контейнер", true),
      ],
    }),
    c("apply", "Apply a configuration", "Применить конфигурацию", {
      args: "none",
      options: [o(["-f", "--filename"], "File or directory", "Файл или папка", true)],
    }),
    c("delete", "Delete resources", "Удалить ресурсы", { args: "none" }),
    c("exec", "Execute in a container", "Выполнить в контейнере", {
      args: "none",
      options: [o(["-it"], "Interactive", "Интерактивно")],
    }),
    c("port-forward", "Forward local ports", "Пробросить порты", { args: "none" }),
    c("rollout", "Manage rollouts", "Управление выкатками", {
      args: "none",
      subcommands: [
        c("restart", "Restart a resource", "Перезапустить", { args: "none" }),
        c("status", "Rollout status", "Статус выкатки", { args: "none" }),
        c("undo", "Roll back", "Откатить", { args: "none" }),
      ],
    }),
    c("scale", "Set replicas", "Изменить число реплик", { args: "none" }),
    c("config", "Modify kubeconfig", "Настройки kubeconfig", {
      args: "none",
      subcommands: [
        c("get-contexts", "List contexts", "Список контекстов", { args: "none" }),
        c("use-context", "Switch context", "Сменить контекст", { args: "none" }),
      ],
    }),
    c("top", "Resource usage", "Потребление ресурсов", {
      args: "none",
      subcommands: [
        c("pods", "Pods", "Поды", { args: "none" }),
        c("nodes", "Nodes", "Узлы", { args: "none" }),
      ],
    }),
  ],
});

const systemctl = c("systemctl", "Control systemd services", "Управление службами systemd", {
  args: "none",
  subcommands: [
    c("status", "Show service status", "Состояние службы", { args: "none" }),
    c("start", "Start a service", "Запустить службу", { args: "none" }),
    c("stop", "Stop a service", "Остановить службу", { args: "none" }),
    c("restart", "Restart a service", "Перезапустить службу", { args: "none" }),
    c("reload", "Reload configuration", "Перечитать конфигурацию", { args: "none" }),
    c("enable", "Start at boot", "Включить автозапуск", {
      args: "none",
      options: [o("--now", "Also start now", "И запустить сейчас")],
    }),
    c("disable", "Do not start at boot", "Выключить автозапуск", { args: "none" }),
    c("daemon-reload", "Reload unit files", "Перечитать файлы юнитов", { args: "none" }),
    c("list-units", "List units", "Список юнитов", {
      args: "none",
      options: [
        o("--failed", "Only failed", "Только упавшие"),
        o("--type", "Unit type", "Тип юнита", true),
      ],
    }),
    c("is-active", "Check whether active", "Работает ли служба", { args: "none" }),
  ],
});

const apt = c("apt", "Debian/Ubuntu package manager", "Менеджер пакетов Debian/Ubuntu", {
  args: "none",
  subcommands: [
    c("update", "Refresh package lists", "Обновить списки пакетов", { args: "none" }),
    c("upgrade", "Upgrade packages", "Обновить пакеты", {
      args: "none",
      options: [o("-y", "Assume yes", "Не спрашивать подтверждения")],
    }),
    c("install", "Install packages", "Установить пакеты", {
      args: "none",
      options: [o("-y", "Assume yes", "Не спрашивать подтверждения")],
    }),
    c("remove", "Remove packages", "Удалить пакеты", { args: "none" }),
    c("purge", "Remove with configuration", "Удалить вместе с настройками", { args: "none" }),
    c("autoremove", "Remove unused dependencies", "Удалить ненужные зависимости", { args: "none" }),
    c("search", "Search packages", "Искать пакеты", { args: "none" }),
    c("show", "Package details", "Сведения о пакете", { args: "none" }),
    c("list", "List packages", "Список пакетов", {
      args: "none",
      options: [
        o("--installed", "Only installed", "Только установленные"),
        o("--upgradable", "Upgradable", "С доступными обновлениями"),
      ],
    }),
  ],
});

const npm = c("npm", "Node.js package manager", "Менеджер пакетов Node.js", {
  args: "none",
  subcommands: [
    c("install", "Install dependencies", "Установить зависимости", {
      args: "none",
      options: [
        o(["-D", "--save-dev"], "As a dev dependency", "Как dev-зависимость"),
        o(["-g", "--global"], "Globally", "Глобально"),
      ],
    }),
    c("run", "Run a package script", "Запустить скрипт из package.json", { args: "none" }),
    c("ci", "Clean install from lockfile", "Чистая установка по lock-файлу", { args: "none" }),
    c("test", "Run tests", "Запустить тесты", { args: "none" }),
    c("start", "Run the start script", "Запустить скрипт start", { args: "none" }),
    c("update", "Update packages", "Обновить пакеты", { args: "none" }),
    c("uninstall", "Remove a package", "Удалить пакет", { args: "none" }),
    c("outdated", "List outdated packages", "Устаревшие пакеты", { args: "none" }),
    c("init", "Create package.json", "Создать package.json", {
      args: "none",
      options: [o(["-y", "--yes"], "Accept defaults", "Значения по умолчанию")],
    }),
    c("audit", "Security audit", "Проверка уязвимостей", { args: "none" }),
  ],
});

const cargo = c("cargo", "Rust package manager", "Менеджер пакетов Rust", {
  args: "none",
  subcommands: [
    c("build", "Compile the package", "Собрать проект", {
      args: "none",
      options: [o(["-r", "--release"], "Optimized build", "Оптимизированная сборка")],
    }),
    c("run", "Build and run", "Собрать и запустить", {
      args: "none",
      options: [o(["-r", "--release"], "Optimized build", "Оптимизированная сборка")],
    }),
    c("test", "Run tests", "Запустить тесты", { args: "none" }),
    c("check", "Check without building", "Проверить без сборки", { args: "none" }),
    c("clippy", "Run the linter", "Запустить линтер", { args: "none" }),
    c("fmt", "Format the code", "Отформатировать код", { args: "none" }),
    c("add", "Add a dependency", "Добавить зависимость", { args: "none" }),
    c("update", "Update dependencies", "Обновить зависимости", { args: "none" }),
    c("new", "Create a package", "Создать проект", { args: "none" }),
    c("doc", "Build documentation", "Собрать документацию", {
      args: "none",
      options: [o("--open", "Open in the browser", "Открыть в браузере")],
    }),
  ],
});

const journalctl = c("journalctl", "Query the systemd journal", "Журнал systemd", {
  args: "none",
  options: [
    o(["-u", "--unit"], "Only this service", "Только эта служба", true),
    o(["-f", "--follow"], "Follow new entries", "Следить за новыми записями"),
    o(["-n", "--lines"], "Number of lines", "Число строк", true),
    o(
      "--since",
      'Entries since (e.g. "1 hour ago")',
      'Записи начиная с (например, "1 hour ago")',
      true,
    ),
    o(["-p", "--priority"], "Priority (err, warning…)", "Важность (err, warning…)", true),
    o(["-b", "--boot"], "Current boot", "С текущей загрузки"),
    o(["-x", "--catalog"], "Explanations", "С пояснениями"),
    o(["-e", "--pager-end"], "Jump to the end", "Сразу в конец"),
  ],
});

/** Commands with only a description and common options. */
const simple: SpecCommand[] = [
  c("ls", "List directory contents", "Список файлов", {
    options: [
      o("-l", "Long format", "Подробно"),
      o("-a", "Include hidden files", "Включая скрытые"),
      o("-h", "Human-readable sizes", "Размеры в КБ/МБ"),
      o("-t", "Sort by time", "Сортировать по времени"),
      o("-S", "Sort by size", "Сортировать по размеру"),
      o("-R", "Recursive", "Рекурсивно"),
    ],
  }),
  c("cd", "Change directory", "Перейти в папку", { args: "dir" }),
  c("pwd", "Print working directory", "Показать текущую папку", { args: "none" }),
  c("cat", "Print files", "Вывести содержимое файлов"),
  c("less", "Page through a file", "Постраничный просмотр файла"),
  c("head", "First lines of a file", "Начало файла", {
    options: [o("-n", "Number of lines", "Число строк", true)],
  }),
  c("tail", "Last lines of a file", "Конец файла", {
    options: [
      o("-n", "Number of lines", "Число строк", true),
      o("-f", "Follow appended data", "Следить за дописыванием"),
      o("-F", "Follow, survive rotation", "Следить, переживая ротацию"),
    ],
  }),
  c("cp", "Copy files", "Копировать файлы", {
    options: [
      o(["-r", "-R"], "Recursively", "Рекурсивно"),
      o("-a", "Archive (keep attributes)", "С сохранением атрибутов"),
      o("-i", "Ask before overwrite", "Спрашивать перед перезаписью"),
    ],
  }),
  c("mv", "Move or rename", "Переместить или переименовать", {
    options: [
      o("-i", "Ask before overwrite", "Спрашивать перед перезаписью"),
      o("-n", "Never overwrite", "Не перезаписывать"),
    ],
  }),
  c("rm", "Remove files", "Удалить файлы", {
    options: [
      o(["-r", "-R"], "Recursively", "Рекурсивно"),
      o("-f", "Force, no prompts", "Принудительно, без вопросов"),
      o("-i", "Ask for each file", "Спрашивать для каждого файла"),
    ],
  }),
  c("mkdir", "Create directories", "Создать папки", {
    options: [o("-p", "Create parents as needed", "Создавать родительские папки")],
  }),
  c("touch", "Create or update a file", "Создать файл или обновить дату"),
  c("ln", "Make links", "Создать ссылку", {
    options: [o("-s", "Symbolic link", "Символическая ссылка")],
  }),
  c("chmod", "Change permissions", "Изменить права доступа", {
    options: [o("-R", "Recursively", "Рекурсивно")],
  }),
  c("chown", "Change owner", "Изменить владельца", {
    options: [o("-R", "Recursively", "Рекурсивно")],
  }),
  c("find", "Search for files", "Поиск файлов", {
    args: "dir",
    options: [
      o("-name", "Match a name pattern", "По шаблону имени", true),
      o("-iname", "Case-insensitive name", "По имени без учёта регистра", true),
      o("-type", "f = file, d = directory", "f — файл, d — папка", true),
      o("-size", "By size (e.g. +100M)", "По размеру (например, +100M)", true),
      o("-mtime", "By modification days", "По дням изменения", true),
      o("-delete", "Delete matches", "Удалить найденное"),
      o("-exec", "Run a command on matches", "Выполнить команду для найденного", true),
    ],
  }),
  c("grep", "Search text by pattern", "Поиск текста по шаблону", {
    options: [
      o("-r", "Recursively", "Рекурсивно"),
      o("-i", "Ignore case", "Без учёта регистра"),
      o("-n", "Show line numbers", "Номера строк"),
      o("-v", "Invert match", "Строки без совпадений"),
      o("-l", "Only file names", "Только имена файлов"),
      o("-E", "Extended regex", "Расширенные регулярные выражения"),
      o(["-C", "--context"], "Context lines", "Строк контекста", true),
    ],
  }),
  c("tar", "Archive files", "Архивация файлов", {
    options: [
      o("-c", "Create an archive", "Создать архив"),
      o("-x", "Extract", "Распаковать"),
      o("-t", "List contents", "Показать содержимое"),
      o("-z", "gzip compression", "Сжатие gzip"),
      o("-J", "xz compression", "Сжатие xz"),
      o("-v", "Verbose", "Подробно"),
      o("-f", "Archive file", "Файл архива", true),
      o("-C", "Change to directory", "Распаковать в папку", true),
    ],
  }),
  c("zip", "Create zip archives", "Создать zip-архив", {
    options: [o("-r", "Recursively", "Рекурсивно")],
  }),
  c("unzip", "Extract zip archives", "Распаковать zip-архив", {
    options: [o("-d", "Target directory", "Папка назначения", true)],
  }),
  c("ps", "List processes", "Список процессов", {
    args: "none",
    options: [
      o("aux", "All processes, BSD style", "Все процессы"),
      o("-ef", "All processes, full format", "Все процессы, полный формат"),
    ],
  }),
  c("top", "Live process monitor", "Монитор процессов", { args: "none" }),
  c("htop", "Interactive process viewer", "Интерактивный монитор процессов", { args: "none" }),
  c("kill", "Send a signal to a process", "Завершить процесс (послать сигнал)", {
    args: "none",
    options: [
      o("-9", "Force kill (SIGKILL)", "Принудительно (SIGKILL)"),
      o("-15", "Graceful stop (SIGTERM)", "Корректно (SIGTERM)"),
    ],
  }),
  c("pkill", "Kill processes by name", "Завершить процессы по имени", {
    args: "none",
    options: [o("-f", "Match the full command line", "По полной командной строке")],
  }),
  c("df", "Disk free space", "Свободное место на дисках", {
    args: "none",
    options: [
      o("-h", "Human-readable sizes", "Размеры в ГБ/МБ"),
      o("-T", "Show filesystem type", "Тип файловой системы"),
    ],
  }),
  c("du", "Disk usage of files", "Сколько места занимают файлы", {
    options: [
      o("-h", "Human-readable sizes", "Размеры в ГБ/МБ"),
      o("-s", "Summary only", "Только итог"),
      o("--max-depth", "Depth limit", "Глубина", true),
    ],
  }),
  c("free", "Memory usage", "Использование памяти", {
    args: "none",
    options: [o("-h", "Human-readable sizes", "Размеры в ГБ/МБ")],
  }),
  c("uptime", "System uptime and load", "Время работы и нагрузка", { args: "none" }),
  c("ssh", "Remote login", "Подключение по SSH", {
    args: "none",
    options: [
      o("-p", "Port", "Порт", true),
      o("-i", "Identity (key) file", "Файл ключа", true),
      o("-L", "Local port forwarding", "Проброс локального порта", true),
      o("-J", "Jump host", "Jump-хост", true),
      o("-v", "Verbose", "Подробный вывод"),
    ],
  }),
  c("scp", "Copy files over SSH", "Копировать файлы по SSH", {
    options: [o("-r", "Recursively", "Рекурсивно"), o("-P", "Port", "Порт", true)],
  }),
  c("rsync", "Sync files", "Синхронизация файлов", {
    options: [
      o("-a", "Archive mode", "Режим архива"),
      o("-v", "Verbose", "Подробно"),
      o("-z", "Compress", "Сжимать"),
      o("-P", "Progress and partial", "Прогресс и докачка"),
      o("--delete", "Delete extraneous files", "Удалять лишние файлы"),
      o(["-n", "--dry-run"], "Dry run", "Пробный прогон"),
    ],
  }),
  c("curl", "Transfer data from URLs", "Запросы по URL", {
    args: "none",
    options: [
      o("-L", "Follow redirects", "Следовать редиректам"),
      o("-o", "Write to file", "Сохранить в файл", true),
      o("-O", "Save with remote name", "Сохранить под исходным именем"),
      o("-I", "Headers only", "Только заголовки"),
      o(["-X", "--request"], "HTTP method", "HTTP-метод", true),
      o(["-H", "--header"], "Add a header", "Добавить заголовок", true),
      o(["-d", "--data"], "Request body", "Тело запроса", true),
      o(["-s", "--silent"], "Silent", "Без прогресса"),
    ],
  }),
  c("wget", "Download files", "Скачать файлы", {
    args: "none",
    options: [
      o("-O", "Output file", "Файл для сохранения", true),
      o("-c", "Continue download", "Докачать"),
    ],
  }),
  c("ping", "Check host reachability", "Проверить доступность хоста", {
    args: "none",
    options: [o("-c", "Number of packets", "Число пакетов", true)],
  }),
  c("ip", "Network configuration", "Сетевые настройки", {
    args: "none",
    subcommands: [
      c("a", "Addresses", "IP-адреса", { args: "none" }),
      c("r", "Routes", "Маршруты", { args: "none" }),
      c("link", "Interfaces", "Интерфейсы", { args: "none" }),
    ],
  }),
  c("ss", "Socket statistics", "Сетевые соединения и порты", {
    args: "none",
    options: [
      o("-tulpn", "Listening TCP/UDP with processes", "Слушающие TCP/UDP-порты с процессами"),
      o("-s", "Summary", "Сводка"),
    ],
  }),
  c("sudo", "Run as another user", "Выполнить от имени администратора", { args: "none" }),
  c("nano", "Simple text editor", "Простой текстовый редактор"),
  c("vim", "Vi improved editor", "Редактор Vim"),
  c("crontab", "Scheduled jobs", "Задания по расписанию", {
    args: "none",
    options: [o("-e", "Edit", "Редактировать"), o("-l", "List", "Показать")],
  }),
  c("ufw", "Simple firewall", "Простой файрвол", {
    args: "none",
    subcommands: [
      c("status", "Show rules", "Показать правила", { args: "none" }),
      c("allow", "Allow a port", "Разрешить порт", { args: "none" }),
      c("deny", "Deny a port", "Запретить порт", { args: "none" }),
      c("enable", "Turn on", "Включить", { args: "none" }),
      c("disable", "Turn off", "Выключить", { args: "none" }),
    ],
  }),
  c("python3", "Python interpreter", "Интерпретатор Python", {
    options: [
      o("-m", "Run a module", "Запустить модуль", true),
      o("-c", "Run a command", "Выполнить код", true),
    ],
  }),
  c("pip", "Python package installer", "Установщик пакетов Python", {
    args: "none",
    subcommands: [
      c("install", "Install packages", "Установить пакеты", {
        args: "none",
        options: [
          o("-r", "From requirements file", "Из файла requirements", true),
          o(["-U", "--upgrade"], "Upgrade", "Обновить"),
        ],
      }),
      c("list", "Installed packages", "Установленные пакеты", { args: "none" }),
      c("freeze", "Requirements format", "В формате requirements", { args: "none" }),
      c("uninstall", "Remove packages", "Удалить пакеты", { args: "none" }),
    ],
  }),
  c("node", "Node.js runtime", "Среда выполнения Node.js"),
  c("make", "Build with Makefile", "Сборка по Makefile", { args: "none" }),
  c("history", "Command history", "История команд", { args: "none" }),
  c("echo", "Print text", "Вывести текст", { args: "none" }),
  c("which", "Locate a command", "Где находится программа", { args: "none" }),
  c("whoami", "Current user", "Текущий пользователь", { args: "none" }),
  c("clear", "Clear the screen", "Очистить экран", { args: "none" }),
  c("exit", "Exit the shell", "Выйти из оболочки", { args: "none" }),
  c("watch", "Run a command repeatedly", "Повторять команду периодически", {
    args: "none",
    options: [o("-n", "Interval in seconds", "Интервал в секундах", true)],
  }),
  c("tmux", "Terminal multiplexer", "Терминальный мультиплексор", {
    args: "none",
    subcommands: [
      c("new", "New session", "Новая сессия", {
        args: "none",
        options: [o("-s", "Session name", "Имя сессии", true)],
      }),
      c("attach", "Attach to a session", "Подключиться к сессии", {
        args: "none",
        options: [o("-t", "Target session", "Сессия", true)],
      }),
      c("ls", "List sessions", "Список сессий", { args: "none" }),
    ],
  }),
];

export const SPECS: SpecCommand[] = [
  git,
  docker,
  kubectl,
  systemctl,
  journalctl,
  apt,
  npm,
  cargo,
  ...simple,
];

const byName = new Map(SPECS.map((s) => [s.name, s]));
export const findSpec = (name: string) => byName.get(name);
