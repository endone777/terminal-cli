// Built-in recipes: ready-made commands found by describing the task.
// `{{name}}` marks a value Orbit asks for before inserting the command.
import { l, type Recipe } from "./types";

const r = (id: string, command: string, en: string, ru: string, tags: string[]): Recipe => ({
  id,
  command,
  description: l(en, ru),
  tags,
});

export const RECIPES: Recipe[] = [
  r(
    "big-files",
    "find {{dir}} -type f -size +{{size}} -exec ls -lh {} + 2>/dev/null | sort -k5 -h | tail -n 20",
    "Find the largest files",
    "Найти самые большие файлы",
    ["disk", "files", "диск", "файлы", "размер"],
  ),
  r(
    "dir-sizes",
    "du -h --max-depth=1 {{dir}} 2>/dev/null | sort -h",
    "Size of each folder",
    "Размер каждой папки",
    ["disk", "диск", "место", "папки"],
  ),
  r("disk-free", "df -hT -x tmpfs -x devtmpfs", "Free disk space", "Свободное место на дисках", [
    "disk",
    "диск",
    "место",
  ]),
  r("mem", "free -h", "Memory usage", "Сколько памяти занято", [
    "memory",
    "ram",
    "память",
    "оперативка",
  ]),
  r(
    "top-cpu",
    "ps aux --sort=-%cpu | head -n 15",
    "Processes using the most CPU",
    "Процессы, которые больше всего грузят процессор",
    ["cpu", "processes", "процессор", "нагрузка", "процессы"],
  ),
  r(
    "top-mem",
    "ps aux --sort=-%mem | head -n 15",
    "Processes using the most memory",
    "Процессы, которые занимают больше всего памяти",
    ["memory", "processes", "память", "процессы"],
  ),
  r(
    "ports",
    "sudo ss -tulpn",
    "Listening ports and their processes",
    "Какие порты слушаются и кем",
    ["network", "ports", "сеть", "порты"],
  ),
  r(
    "port-who",
    "sudo ss -tulpn | grep ':{{port}} '",
    "Which process uses a port",
    "Какой процесс занял порт",
    ["network", "ports", "порт", "занят"],
  ),
  r(
    "port-kill",
    "sudo fuser -k {{port}}/tcp",
    "Kill the process on a port",
    "Убить процесс на порту",
    ["ports", "kill", "порт", "убить", "освободить"],
  ),
  r("kill-name", "pkill -f '{{name}}'", "Kill processes by name", "Завершить процессы по имени", [
    "kill",
    "processes",
    "убить",
    "процесс",
  ]),
  r(
    "svc-logs",
    "journalctl -u {{service}} -f -n 100",
    "Follow a service's logs",
    "Смотреть логи службы в реальном времени",
    ["logs", "systemd", "логи", "служба", "сервис"],
  ),
  r(
    "svc-restart",
    "sudo systemctl restart {{service}} && systemctl status {{service}} --no-pager",
    "Restart a service and show its status",
    "Перезапустить службу и показать статус",
    ["systemd", "служба", "перезапуск"],
  ),
  r("failed-units", "systemctl --failed", "Services that failed", "Упавшие службы", [
    "systemd",
    "службы",
    "ошибки",
  ]),
  r(
    "boot-errors",
    "journalctl -p err -b --no-pager | tail -n 50",
    "Errors since boot",
    "Ошибки с момента загрузки",
    ["logs", "errors", "логи", "ошибки"],
  ),
  r("tail-log", "tail -F {{file}}", "Follow a log file", "Следить за лог-файлом", [
    "logs",
    "логи",
    "файл",
  ]),
  r(
    "grep-dir",
    "grep -rn --color=always '{{text}}' {{dir}}",
    "Search text in files",
    "Найти текст в файлах",
    ["search", "text", "поиск", "текст"],
  ),
  r(
    "find-name",
    "find {{dir}} -iname '*{{name}}*' 2>/dev/null",
    "Find files by name",
    "Найти файлы по имени",
    ["search", "files", "поиск", "файлы"],
  ),
  r(
    "recent-files",
    "find {{dir}} -type f -mmin -{{minutes}} 2>/dev/null",
    "Files changed in the last minutes",
    "Файлы, изменённые за последние минуты",
    ["files", "файлы", "изменённые"],
  ),
  r(
    "tar-create",
    "tar -czvf {{archive}}.tar.gz {{path}}",
    "Create a .tar.gz archive",
    "Упаковать в архив .tar.gz",
    ["archive", "архив", "упаковать"],
  ),
  r(
    "tar-extract",
    "tar -xzvf {{archive}} -C {{dir}}",
    "Extract a .tar.gz archive",
    "Распаковать архив .tar.gz",
    ["archive", "архив", "распаковать"],
  ),
  r("my-ip", "curl -s https://ifconfig.me; echo", "Public IP address", "Внешний IP-адрес", [
    "network",
    "ip",
    "сеть",
    "адрес",
  ]),
  r("local-ip", "ip -brief address", "Local IP addresses", "Локальные IP-адреса", [
    "network",
    "ip",
    "сеть",
  ]),
  r(
    "http-check",
    "curl -sS -o /dev/null -w '%{http_code} %{time_total}s\\n' {{url}}",
    "Check a URL's status and response time",
    "Проверить код ответа и время ответа сайта",
    ["http", "сайт", "проверить"],
  ),
  r("os-info", "cat /etc/os-release; uname -a", "OS and kernel version", "Версия системы и ядра", [
    "system",
    "система",
    "версия",
  ]),
  r(
    "who-logged",
    "who; last -n 10",
    "Who is logged in and recent logins",
    "Кто в системе и последние входы",
    ["users", "пользователи", "входы"],
  ),
  r(
    "docker-clean",
    "docker system prune -af --volumes",
    "Remove all unused Docker data",
    "Удалить все неиспользуемые данные Docker",
    ["docker", "очистка"],
  ),
  r(
    "docker-stats",
    "docker stats --no-stream",
    "Docker containers' resource usage",
    "Сколько ресурсов едят контейнеры",
    ["docker", "ресурсы"],
  ),
  r(
    "docker-logs",
    "docker logs -f --tail 200 {{container}}",
    "Follow a container's logs",
    "Логи контейнера в реальном времени",
    ["docker", "логи"],
  ),
  r(
    "docker-shell",
    "docker exec -it {{container}} sh",
    "Shell inside a container",
    "Зайти в контейнер",
    ["docker", "shell", "консоль"],
  ),
  r(
    "git-undo",
    "git reset --soft HEAD~1",
    "Undo the last commit, keep changes",
    "Отменить последний коммит, сохранив изменения",
    ["git", "отменить", "коммит"],
  ),
  r(
    "git-branches",
    "git branch -a --sort=-committerdate",
    "Branches by last commit",
    "Ветки по дате последнего коммита",
    ["git", "ветки"],
  ),
  r(
    "git-log",
    "git log --oneline --graph --decorate -n 30",
    "Compact commit graph",
    "Компактный граф коммитов",
    ["git", "история"],
  ),
  r(
    "cert-expiry",
    "echo | openssl s_client -servername {{host}} -connect {{host}}:443 2>/dev/null | openssl x509 -noout -dates",
    "When a site's TLS certificate expires",
    "Когда истекает SSL-сертификат сайта",
    ["ssl", "tls", "сертификат"],
  ),
  r(
    "apt-upgrade",
    "sudo apt update && sudo apt upgrade -y",
    "Update all packages",
    "Обновить все пакеты",
    ["apt", "обновить", "пакеты"],
  ),
  r("cron-list", "crontab -l", "Scheduled jobs", "Задания по расписанию", ["cron", "расписание"]),
  r(
    "serve-dir",
    "python3 -m http.server {{port}}",
    "Serve the current folder over HTTP",
    "Раздать текущую папку по HTTP",
    ["http", "сервер", "раздать"],
  ),
  r(
    "watch-cmd",
    "watch -n 2 '{{command}}'",
    "Repeat a command every 2 seconds",
    "Повторять команду каждые 2 секунды",
    ["watch", "повторять"],
  ),
  r(
    "ssh-keygen",
    "ssh-keygen -t ed25519 -C '{{comment}}'",
    "Generate an SSH key",
    "Создать SSH-ключ",
    ["ssh", "ключ"],
  ),
  r(
    "ssh-copy",
    "ssh-copy-id {{user}}@{{host}}",
    "Install your SSH key on a server",
    "Установить свой SSH-ключ на сервер",
    ["ssh", "ключ", "сервер"],
  ),
];

/** Placeholders like {{port}} in order of first appearance. */
export function placeholders(command: string): string[] {
  const out: string[] = [];
  for (const m of command.matchAll(/\{\{(\w+)\}\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

export function fillPlaceholders(command: string, values: Record<string, string>): string {
  return command.replace(/\{\{(\w+)\}\}/g, (m, k: string) => values[k] ?? m);
}
