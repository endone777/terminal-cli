// Declarative description of the settings window: every field with its labels
// (en/ru), control type, limits and visibility. The UI is generated from this.
import type { PlatformInfo } from "@/lib/ipc";
import { l, type L10n } from "@/suggest/types";

export type FieldType = "bool" | "number" | "range" | "select" | "text" | "theme" | "shell";

export interface Field {
  path: string;
  type: FieldType;
  label: L10n;
  hint?: L10n;
  min?: number;
  max?: number;
  step?: number;
  unit?: L10n;
  options?: { value: string; label: L10n }[];
  /** Hidden where the setting has no effect. */
  when?: (p: PlatformInfo | null) => boolean;
}

export type SectionId =
  | "appearance"
  | "font"
  | "cursor"
  | "terminal"
  | "mouse"
  | "tabs"
  | "suggest"
  | "ssh"
  | "monitor"
  | "security"
  | "environments"
  | "databases"
  | "sqlTemplates"
  | "keys"
  | "backup";

export interface Section {
  id: SectionId;
  title: L10n;
  fields: Field[];
}

const o = (value: string, en: string, ru: string) => ({ value, label: l(en, ru) });
const px = l("px", "пкс");
const sec = l("s", "с");
const min = l("min", "мин");

const WEIGHTS = ["100", "200", "300", "normal", "500", "600", "bold", "800", "900"].map((w) =>
  o(
    w,
    w === "normal" ? "Normal (400)" : w === "bold" ? "Bold (700)" : w,
    w === "normal" ? "Обычный (400)" : w === "bold" ? "Жирный (700)" : w,
  ),
);

export const SECTIONS: Section[] = [
  {
    id: "appearance",
    title: l("Appearance", "Внешний вид"),
    fields: [
      {
        path: "appearance.language",
        type: "select",
        label: l("Language", "Язык"),
        options: [
          o("auto", "Auto (system)", "Авто (как в системе)"),
          o("ru", "Русский", "Русский"),
          o("en", "English", "English"),
        ],
      },
      {
        path: "appearance.theme",
        type: "theme",
        label: l("Color theme", "Цветовая тема"),
        hint: l(
          "Own themes: put JSON files into the themes folder of the config directory.",
          "Свои темы: положите JSON-файлы в папку themes в папке настроек.",
        ),
      },
      {
        path: "appearance.uiScale",
        type: "range",
        min: 0.8,
        max: 1.5,
        step: 0.05,
        label: l("Interface scale", "Масштаб интерфейса"),
        hint: l(
          "Tabs, panels and dialogs. The terminal text has its own font size.",
          "Вкладки, панели и диалоги. У текста терминала свой размер шрифта.",
        ),
      },
      {
        path: "appearance.opacity",
        type: "range",
        min: 0.4,
        max: 1,
        step: 0.05,
        label: l("Background opacity", "Непрозрачность фона"),
        when: (p) => !!p?.transparent,
      },
      {
        path: "appearance.roundedCorners",
        type: "bool",
        label: l("Rounded window corners", "Скруглённые углы окна"),
        when: (p) => !!p?.transparent,
      },
      { path: "appearance.animations", type: "bool", label: l("Animations", "Анимации") },
      {
        path: "appearance.gpu",
        type: "select",
        label: l("Hardware acceleration", "Аппаратное ускорение"),
        hint: l(
          "Off: less CPU and memory in virtual machines and without a GPU driver. Takes effect after a restart.",
          "Выкл — меньше нагрузка на процессор и память в виртуальных машинах и без драйвера видеокарты. Применяется после перезапуска.",
        ),
        options: [
          o("auto", "Auto (off without a GPU)", "Авто (выкл без видеокарты)"),
          o("on", "On", "Вкл"),
          o("off", "Off", "Выкл"),
        ],
        when: (p) => p?.os === "linux",
      },
    ],
  },
  {
    id: "font",
    title: l("Font", "Шрифт"),
    fields: [
      {
        path: "appearance.fontFamily",
        type: "text",
        label: l("Font family", "Семейство шрифтов"),
        hint: l(
          "A CSS font list; the first installed font is used.",
          "Список шрифтов через запятую; используется первый установленный.",
        ),
      },
      {
        path: "appearance.fontSize",
        type: "number",
        min: 8,
        max: 40,
        step: 1,
        unit: px,
        label: l("Font size", "Размер шрифта"),
      },
      {
        path: "appearance.lineHeight",
        type: "range",
        min: 1,
        max: 2,
        step: 0.05,
        label: l("Line height", "Межстрочный интервал"),
      },
      {
        path: "appearance.letterSpacing",
        type: "range",
        min: -2,
        max: 6,
        step: 0.5,
        unit: px,
        label: l("Letter spacing", "Межбуквенный интервал"),
      },
      {
        path: "appearance.fontWeight",
        type: "select",
        options: WEIGHTS,
        label: l("Regular weight", "Насыщенность обычного текста"),
      },
      {
        path: "appearance.fontWeightBold",
        type: "select",
        options: WEIGHTS,
        label: l("Bold weight", "Насыщенность жирного текста"),
      },
    ],
  },
  {
    id: "cursor",
    title: l("Cursor", "Курсор"),
    fields: [
      {
        path: "appearance.cursorStyle",
        type: "select",
        label: l("Shape", "Форма"),
        options: [
          o("bar", "Bar", "Черта"),
          o("block", "Block", "Блок"),
          o("underline", "Underline", "Подчёркивание"),
        ],
      },
      { path: "appearance.cursorBlink", type: "bool", label: l("Blink", "Мигание") },
      {
        path: "appearance.cursorWidth",
        type: "number",
        min: 1,
        max: 6,
        step: 1,
        unit: px,
        label: l("Bar width", "Толщина черты"),
      },
      {
        path: "appearance.cursorInactiveStyle",
        type: "select",
        label: l("When the pane is not focused", "Когда панель не в фокусе"),
        options: [
          o("outline", "Outline", "Контур"),
          o("block", "Block", "Блок"),
          o("bar", "Bar", "Черта"),
          o("underline", "Underline", "Подчёркивание"),
          o("none", "Hidden", "Скрыт"),
        ],
      },
    ],
  },
  {
    id: "terminal",
    title: l("Terminal", "Терминал"),
    fields: [
      {
        path: "terminal.scrollback",
        type: "number",
        min: 500,
        max: 200000,
        step: 500,
        label: l("Scrollback lines", "Строк прокрутки"),
        hint: l(
          "More lines use more memory per pane.",
          "Больше строк — больше памяти на каждую панель.",
        ),
      },
      {
        path: "appearance.padding",
        type: "number",
        min: 0,
        max: 40,
        step: 1,
        unit: px,
        label: l("Padding around text", "Отступ вокруг текста"),
      },
      {
        path: "appearance.minimumContrastRatio",
        type: "range",
        min: 1,
        max: 7,
        step: 0.5,
        label: l("Minimum contrast", "Минимальный контраст"),
        hint: l(
          "Lightens or darkens text that is hard to read on its background. 1 = off, 4.5 = WCAG AA.",
          "Осветляет или затемняет плохо читаемый текст. 1 — выкл, 4.5 — уровень WCAG AA.",
        ),
      },
      {
        path: "appearance.boldIsBright",
        type: "bool",
        label: l("Bold text in bright colors", "Жирный текст ярким цветом"),
      },
      {
        path: "terminal.optionKey",
        type: "select",
        label: l("Option key", "Клавиша Option"),
        hint: l(
          "Meta sends Esc+key (Option+B / Option+F move by words in the shell). Auto types characters the layout puts on Option (@ [ { | ~ on German, French…) and uses Meta for the rest.",
          "Meta отправляет Esc+клавишу (Option+B / Option+F — переход по словам в shell). «Авто» вводит символы, которые раскладка даёт с Option (@ [ { | ~ в немецкой, французской…), а для остальных клавиш работает как Meta.",
        ),
        options: [
          o("auto", "Auto", "Авто"),
          o("meta", "Meta (Esc+key)", "Meta (Esc+клавиша)"),
          o("chars", "Types characters", "Ввод символов"),
          o("left", "Left Meta, right types characters", "Левый — Meta, правый — символы"),
        ],
        when: (p) => p?.os === "macos",
      },
      {
        path: "terminal.wordSeparators",
        type: "text",
        label: l("Word separators", "Разделители слов"),
        hint: l(
          "Characters that end a word on double-click.",
          "Символы, на которых останавливается выделение двойным кликом.",
        ),
      },
      {
        path: "terminal.bell",
        type: "select",
        label: l("Bell", "Звонок"),
        options: [
          o("visual", "Flash", "Вспышка"),
          o("sound", "Sound", "Звук"),
          o("both", "Flash and sound", "Вспышка и звук"),
          o("off", "Off", "Выключен"),
        ],
      },
      {
        path: "terminal.shellIntegration",
        type: "bool",
        label: l("Shell integration", "Интеграция с оболочкой"),
        hint: l(
          "Lets Orbit know the prompt, folder and exit codes of local shells. Applies to new tabs.",
          "Даёт Orbit знать промпт, папку и коды выхода локальных оболочек. Для новых вкладок.",
        ),
      },
      {
        path: "terminal.sshIntegration",
        type: "bool",
        label: l("Shell integration on SSH servers", "Интеграция с оболочкой на SSH-серверах"),
        hint: l(
          "After connecting, quietly loads the same hooks into bash or zsh on the server: blocks, folder and exit codes work there too. Nothing is written to the server.",
          "После подключения незаметно загружает те же хуки в bash или zsh на сервере: блоки, папка и коды выхода работают и там. На сервер ничего не записывается.",
        ),
      },
      {
        path: "blocks.enabled",
        type: "bool",
        label: l("Command blocks", "Блоки команд"),
        hint: l(
          "A command and its output form one block: select, copy, filter, re-run. Needs shell integration.",
          "Команда и её вывод образуют блок: выделение, копирование, фильтр, повтор. Нужна интеграция с оболочкой.",
        ),
      },
      {
        path: "blocks.clickToSelect",
        type: "bool",
        label: l("Select a block by clicking it", "Выделять блок кликом"),
      },
      {
        path: "blocks.stickyHeader",
        type: "bool",
        label: l("Pin the command above long output", "Закреплять команду над длинным выводом"),
      },
    ],
  },
  {
    id: "mouse",
    title: l("Mouse & clipboard", "Мышь и буфер обмена"),
    fields: [
      {
        path: "terminal.copyOnSelect",
        type: "bool",
        label: l("Copy on select", "Копировать при выделении"),
      },
      {
        path: "terminal.trimOnCopy",
        type: "bool",
        label: l(
          "Trim trailing spaces when copying",
          "Убирать пробелы в конце строк при копировании",
        ),
      },
      {
        path: "terminal.rightClick",
        type: "select",
        label: l("Right click", "Правый клик"),
        options: [
          o("menu", "Context menu", "Контекстное меню"),
          o("paste", "Paste", "Вставить"),
          o("none", "Nothing", "Ничего"),
        ],
      },
      {
        path: "terminal.linkModifier",
        type: "select",
        label: l("Open links with", "Открывать ссылки"),
        options: [o("ctrl", "Ctrl+click", "Ctrl+клик"), o("none", "Click", "Клик")],
      },
      {
        path: "terminal.notifyAfterSeconds",
        type: "number",
        min: 0,
        max: 3600,
        step: 5,
        unit: sec,
        label: l("Notify when a long command ends", "Уведомлять о завершении долгой команды"),
        hint: l(
          "A system notification when a command that ran at least this long finishes while the window is in the background or its tab is hidden. 0 turns it off.",
          "Системное уведомление, если команда шла не меньше этого времени и завершилась, пока окно в фоне или её вкладка скрыта. 0 — выключено.",
        ),
      },
      {
        path: "terminal.promptChips",
        type: "bool",
        label: l("Context chips at the prompt", "Контекст у промпта"),
        hint: l(
          "Git branch, virtualenv / conda, Kubernetes context and AWS profile at the right of the prompt line (needs shell integration).",
          "Ветка git, virtualenv / conda, контекст Kubernetes и профиль AWS справа в строке промпта (нужна интеграция с оболочкой).",
        ),
      },
      {
        path: "terminal.hideSecrets",
        type: "bool",
        label: l("Hide secrets in the output", "Скрывать секреты в выводе"),
        hint: l(
          "Tokens, API keys and passwords (GitHub, AWS, JWT, password=…, Bearer …) get covered; a click shows them. Copying still gives the real text. Commands containing them are not saved to Orbit's history.",
          "Токены, API-ключи и пароли (GitHub, AWS, JWT, password=…, Bearer …) закрываются; клик показывает. Копирование отдаёт настоящий текст. Команды с ними не сохраняются в историю Orbit.",
        ),
      },
      {
        path: "terminal.clickMovesCursor",
        type: "bool",
        label: l(
          "Click in the typed command moves the cursor",
          "Клик по набранной команде переносит курсор",
        ),
      },
      {
        path: "terminal.confirmMultilinePaste",
        type: "bool",
        label: l("Confirm multi-line paste", "Подтверждать многострочную вставку"),
      },
    ],
  },
  {
    id: "tabs",
    title: l("Tabs & windows", "Вкладки и окно"),
    fields: [
      {
        path: "quake.hotkey",
        type: "text",
        label: l(
          "Global hotkey to show / hide (Quake mode)",
          "Глобальная клавиша показать / скрыть (Quake-режим)",
        ),
        hint: l(
          "Works in any app, e.g. Ctrl+` or Super+T. Empty: off. May not work under Wayland.",
          "Работает из любой программы, например Ctrl+` или Super+T. Пусто — выключено. Под Wayland может не работать.",
        ),
      },
      {
        path: "quake.dropdown",
        type: "bool",
        label: l("Drop down from the top of the screen", "Выпадать сверху экрана"),
      },
      {
        path: "quake.heightPercent",
        type: "range",
        min: 20,
        max: 100,
        step: 5,
        unit: l("%", "%"),
        label: l("Drop-down height", "Высота выпадающего окна"),
      },
      {
        path: "terminal.defaultShell",
        type: "shell",
        label: l("Default shell", "Оболочка по умолчанию"),
      },
      {
        path: "terminal.startDirectory",
        type: "text",
        label: l("Start folder", "Стартовая папка"),
        hint: l("Empty: home folder. ~ is expanded.", "Пусто — домашняя папка. ~ раскрывается."),
      },
      {
        path: "terminal.tabTitle",
        type: "select",
        label: l("Tab title", "Заголовок вкладки"),
        options: [
          o("process", "Set by the program", "Задаёт программа"),
          o("folder", "Current folder", "Текущая папка"),
          o("shell", "Shell name", "Имя оболочки"),
        ],
      },
      {
        path: "terminal.newTabPosition",
        type: "select",
        label: l("New tab position", "Где открывать новую вкладку"),
        options: [
          o("end", "At the end", "В конце"),
          o("afterCurrent", "After the current one", "После текущей"),
        ],
      },
      {
        path: "terminal.confirmClose",
        type: "bool",
        label: l(
          "Ask before closing active sessions",
          "Спрашивать перед закрытием активных сессий",
        ),
        hint: l(
          "Running commands and open SSH connections.",
          "Запущенные команды и открытые SSH-подключения.",
        ),
      },
      {
        path: "terminal.restoreSession",
        type: "bool",
        label: l("Reopen tabs on startup", "Восстанавливать вкладки при запуске"),
      },
    ],
  },
  {
    id: "suggest",
    title: l("Suggestions", "Подсказки"),
    fields: [
      {
        path: "suggest.enabled",
        type: "bool",
        label: l("Suggestions while typing", "Подсказки при вводе"),
      },
      {
        path: "suggest.ghostText",
        type: "bool",
        label: l("Gray inline completion", "Серый текст-продолжение"),
      },
      {
        path: "suggest.autoShow",
        type: "bool",
        label: l("Show the list automatically", "Показывать список автоматически"),
        hint: l(
          "Off: the list opens with the suggestion key or Ctrl+Space.",
          "Выкл — список открывается клавишей выбора подсказки или Ctrl+Space.",
        ),
      },
      {
        path: "suggest.acceptKey",
        type: "select",
        label: l("Key that picks a suggestion", "Клавиша выбора подсказки"),
        hint: l(
          "Caps Lock: Tab goes to the shell's own completion, and Caps Lock no longer types capitals in the terminal (Shift still does). Enter and → also accept.",
          "Caps Lock — Tab уходит в автодополнение оболочки, а Caps Lock больше не включает заглавные в терминале (Shift работает). Enter и → тоже принимают.",
        ),
        options: [
          o("capslock", "Caps Lock", "Caps Lock"),
          o("tab", "Tab", "Tab"),
          o("none", "None (Enter and → only)", "Нет (только Enter и →)"),
        ],
      },
      {
        path: "suggest.maxItems",
        type: "number",
        min: 3,
        max: 15,
        step: 1,
        label: l("Items in the list", "Пунктов в списке"),
      },
      { path: "suggest.history", type: "bool", label: l("From history", "Из истории") },
      {
        path: "suggest.specs",
        type: "bool",
        label: l("Commands, subcommands and options", "Команды, подкоманды и флаги"),
      },
      { path: "suggest.paths", type: "bool", label: l("Files and folders", "Файлы и папки") },
      { path: "suggest.snippets", type: "bool", label: l("My commands", "Мои команды") },
      {
        path: "suggest.corrections",
        type: "bool",
        label: l("Offer a fix after a failed command", "Предлагать исправление после ошибки"),
        hint: l(
          "Misspelled command or subcommand, or a missing sudo: the fix appears in gray, → accepts it.",
          "Опечатка в команде или подкоманде, нехватка sudo: исправление появляется серым, → принимает его.",
        ),
      },
      {
        path: "suggest.highlight",
        type: "bool",
        label: l("Highlight the command being typed", "Подсвечивать набираемую команду"),
      },
      {
        path: "suggest.unknownCommands",
        type: "bool",
        label: l("Underline unknown commands", "Подчёркивать неизвестные команды"),
        hint: l(
          "Needs shell integration (bash or zsh, also on SSH servers).",
          "Нужна интеграция с оболочкой (bash или zsh, в том числе на SSH-серверах).",
        ),
      },
    ],
  },
  {
    id: "ssh",
    title: l("SSH & SFTP", "SSH и SFTP"),
    fields: [
      {
        path: "ssh.defaultUser",
        type: "text",
        label: l("Default user", "Пользователь по умолчанию"),
        hint: l("For quick connect without user@.", "Для быстрого подключения без user@."),
      },
      {
        path: "ssh.keepaliveSeconds",
        type: "number",
        min: 5,
        max: 600,
        step: 5,
        unit: sec,
        label: l("Keepalive interval", "Интервал keepalive"),
      },
      {
        path: "ssh.connectTimeout",
        type: "number",
        min: 3,
        max: 300,
        step: 1,
        unit: sec,
        label: l("Connection timeout", "Таймаут подключения"),
      },
      {
        path: "sftp.showHidden",
        type: "bool",
        label: l("Show hidden files", "Показывать скрытые файлы"),
      },
      {
        path: "sftp.conflict",
        type: "select",
        label: l("When a file already exists", "Если файл уже существует"),
        options: [
          o("rename", "Keep both (name (1))", "Оставить оба (имя (1))"),
          o("overwrite", "Overwrite", "Перезаписать"),
          o("skip", "Skip", "Пропустить"),
        ],
      },
      {
        path: "vnc.grabKeyboard",
        type: "bool",
        label: l("VNC: capture system shortcuts", "VNC: перехватывать системные сочетания"),
        hint: l(
          "Alt+F4, Alt+Tab, Super and the like go to the remote desktop while the pointer is over it. Move the pointer away to get them back.",
          "Alt+F4, Alt+Tab, Super и прочие уходят на удалённый рабочий стол, пока курсор над ним. Уведите курсор — и они снова работают здесь.",
        ),
        when: (p) => p?.os === "linux",
      },
    ],
  },
  {
    id: "monitor",
    title: l("Monitoring", "Мониторинг"),
    fields: [
      {
        path: "monitor.intervalMs",
        type: "number",
        min: 500,
        max: 10000,
        step: 500,
        unit: l("ms", "мс"),
        label: l("Update interval", "Интервал обновления"),
      },
      {
        path: "monitor.warnAt",
        type: "number",
        min: 10,
        max: 99,
        step: 1,
        unit: l("%", "%"),
        label: l("Warning from", "Предупреждение от"),
      },
      {
        path: "monitor.critAt",
        type: "number",
        min: 10,
        max: 100,
        step: 1,
        unit: l("%", "%"),
        label: l("Critical from", "Критично от"),
      },
      {
        path: "monitor.statusCpu",
        type: "bool",
        label: l("CPU in the status bar", "ЦП в статус-баре"),
      },
      {
        path: "monitor.statusMem",
        type: "bool",
        label: l("Memory in the status bar", "Память в статус-баре"),
      },
      {
        path: "monitor.statusNet",
        type: "bool",
        label: l("Network in the status bar", "Сеть в статус-баре"),
      },
    ],
  },
  {
    id: "security",
    title: l("Security", "Безопасность"),
    fields: [
      {
        path: "security.autoLockMinutes",
        type: "number",
        min: 0,
        max: 1440,
        step: 5,
        unit: min,
        label: l("Lock the password vault after", "Блокировать хранилище через"),
        hint: l("0: never lock automatically.", "0 — не блокировать автоматически."),
      },
      {
        path: "security.lockOnMinimize",
        type: "bool",
        label: l("Lock when the window is minimized", "Блокировать при сворачивании окна"),
      },
    ],
  },
  { id: "environments", title: l("Environments", "Окружения"), fields: [] },
  {
    id: "databases",
    title: l("Databases", "Базы данных"),
    fields: [
      {
        path: "db.lockTimeoutSeconds",
        type: "number",
        min: 0,
        max: 600,
        step: 1,
        unit: sec,
        label: l("Wait for a lock at most", "Ждать блокировку не дольше"),
        hint: l(
          "A statement that cannot get its lock in time fails instead of waiting: a waiting ALTER or UPDATE would queue every other query on the table behind it. 0 — no limit.",
          "Запрос, который не получил блокировку за это время, завершается ошибкой, а не ждёт: ждущий ALTER или UPDATE ставит в очередь за собой все остальные запросы к таблице. 0 — без ограничения.",
        ),
      },
      {
        path: "db.idleTransactionSeconds",
        type: "number",
        min: 0,
        max: 3600,
        step: 5,
        unit: sec,
        label: l(
          "Roll back an idle transaction after",
          "Откатывать простаивающую транзакцию через",
        ),
        hint: l(
          "In manual commit, a transaction where nothing ran for this long is rolled back, releasing its locks. The server also ends such a session a bit later if Orbit is gone (idle_in_transaction_session_timeout). 0 — never.",
          "В ручном коммите транзакция, в которой столько времени ничего не выполнялось, откатывается и отпускает блокировки. Сервер тоже закроет такую сессию чуть позже, если Orbit пропал (idle_in_transaction_session_timeout). 0 — никогда.",
        ),
      },
    ],
  },
  { id: "sqlTemplates", title: l("SQL templates", "Шаблоны SQL"), fields: [] },
  { id: "keys", title: l("Keyboard shortcuts", "Горячие клавиши"), fields: [] },
  { id: "backup", title: l("Export & import", "Экспорт и импорт"), fields: [] },
];
