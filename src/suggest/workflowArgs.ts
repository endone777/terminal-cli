// Arguments of snippets and recipes ("workflows"): what each {{placeholder}}
// means and where its choices come from. Common names get built-in sources.
import type { Snippet, SnippetArg } from "@/lib/ipc";

import { placeholders } from "./recipes";
import { l, type L10n } from "./types";

interface Builtin {
  description: L10n;
  source: string;
}

/** Choices for well-known placeholder names, listed where the command will run. */
export const BUILTIN_ARGS: Record<string, Builtin> = {
  branch: {
    description: l("Git branch", "Ветка git"),
    source: "git branch --format='%(refname:short)'",
  },
  remote: { description: l("Git remote", "Удалённый репозиторий git"), source: "git remote" },
  tag: { description: l("Git tag", "Тег git"), source: "git tag --sort=-creatordate" },
  container: {
    description: l("Docker container", "Контейнер docker"),
    source: "docker ps --format '{{.Names}}'",
  },
  image: {
    description: l("Docker image", "Образ docker"),
    source: "docker images --format '{{.Repository}}:{{.Tag}}'",
  },
  volume: { description: l("Docker volume", "Том docker"), source: "docker volume ls -q" },
  pod: {
    description: l("Kubernetes pod", "Под kubernetes"),
    source: "kubectl get pods --no-headers -o custom-columns=:metadata.name",
  },
  deployment: {
    description: l("Kubernetes deployment", "Deployment kubernetes"),
    source: "kubectl get deployments --no-headers -o custom-columns=:metadata.name",
  },
  namespace: {
    description: l("Kubernetes namespace", "Пространство имён kubernetes"),
    source: "kubectl get namespaces --no-headers -o custom-columns=:metadata.name",
  },
  service: {
    description: l("systemd service", "Служба systemd"),
    source: "systemctl list-units --type=service --all --no-legend --plain | awk '{print $1}'",
  },
  user: { description: l("User", "Пользователь"), source: "cut -d: -f1 /etc/passwd" },
  file: {
    description: l("File in this folder", "Файл в этой папке"),
    source: "ls -1Ap | grep -v '/$'",
  },
  dir: { description: l("Folder", "Папка"), source: "ls -1Ap | grep '/$'" },
};

export interface ArgInfo extends SnippetArg {
  /** The source came from the built-in list, not from the snippet. */
  builtin: boolean;
}

/** Every placeholder of `command` with what is known about it. */
export function argsOf(command: string, snippets: Snippet[], locale: "en" | "ru"): ArgInfo[] {
  const own = snippets.find((s) => s.command === command)?.args ?? [];
  return placeholders(command).map((name) => {
    const mine = own.find((a) => a.name === name);
    const builtin = BUILTIN_ARGS[name];
    const hasOwnChoices = !!mine && (mine.options.length > 0 || mine.source.trim() !== "");
    return {
      name,
      description: mine?.description || (builtin ? builtin.description[locale] : ""),
      default: mine?.default ?? "",
      options: mine?.options ?? [],
      source: hasOwnChoices ? mine.source : (builtin?.source ?? ""),
      builtin: !hasOwnChoices && !!builtin,
    };
  });
}

/** "a, b, c" or "$ git branch" (a command) — how the editor shows an argument's choices. */
export function formatChoices(a: Pick<SnippetArg, "options" | "source">): string {
  return a.source.trim() ? `$ ${a.source.trim()}` : a.options.join(", ");
}

export function parseChoices(text: string): Pick<SnippetArg, "options" | "source"> {
  const t = text.trim();
  if (t.startsWith("$")) return { options: [], source: t.slice(1).trim() };
  return {
    options: t
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
    source: "",
  };
}
