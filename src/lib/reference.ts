// Command reference: ~6800 commands with usage examples from tldr-pages
// (CC BY 4.0), built by scripts/build-reference.py into public/reference.json
// and loaded on first use.

export interface RefExample {
  command: string;
  /** Name of the command it belongs to (tldr page). */
  page: string;
  text: { en: string; ru: string };
  pageDescription: { en: string; ru: string };
  linuxOnly: boolean;
}

interface Indexed extends RefExample {
  /** Lower-cased text the search looks in. */
  hay: string;
}

type RawCommand = [string, string, string, string, [string, string, string][]];

let loading: Promise<Indexed[]> | null = null;

export const REFERENCE_LICENSE = "tldr-pages, © the tldr-pages team and contributors, CC BY 4.0";

export function loadReference(): Promise<Indexed[]> {
  loading ??= fetch("/reference.json")
    .then((r) => {
      if (!r.ok) throw new Error(`reference: ${r.status}`);
      return r.json() as Promise<{ commands: RawCommand[] }>;
    })
    .then(({ commands }) => index(commands))
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}

export function index(commands: RawCommand[]): Indexed[] {
  const out: Indexed[] = [];
  for (const [page, platform, en, ru, examples] of commands) {
    const pageDescription = { en: stripTicks(en), ru: stripTicks(ru) };
    for (const [exEn, exRu, command] of examples)
      out.push({
        command,
        page,
        text: { en: exEn, ru: exRu },
        pageDescription,
        linuxOnly: platform === "linux",
        hay: `${page} ${command} ${exEn} ${exRu}`.toLowerCase(),
      });
  }
  return out;
}

const stripTicks = (s: string) => s.replace(/`/g, "");

/** Everyday commands: they come first when the query only matches descriptions. */
const COMMON = new Set(
  (
    "ls cd cp mv rm mkdir rmdir touch cat less head tail grep find xargs sed awk cut sort uniq wc tr tee diff " +
    "tar gzip gunzip zip unzip xz bzip2 chmod chown chgrp ln stat file du df free top htop ps kill pkill killall " +
    "pgrep nice lsof ss netstat ip ping traceroute dig nslookup host curl wget ssh scp sftp rsync ssh-keygen ssh-copy-id " +
    "systemctl journalctl service crontab at mount umount lsblk blkid fdisk parted mkfs fsck dd sync " +
    "useradd usermod userdel groupadd passwd sudo su id whoami who w last chage " +
    "apt apt-get dpkg dnf yum rpm snap flatpak git docker docker-compose kubectl helm nginx php composer " +
    "mysql mysqldump psql pg_dump redis-cli python python3 pip node npm npx make gcc openssl gpg " +
    "env export alias history watch time timeout date cal uptime uname hostname hostnamectl timedatectl " +
    "nano vim screen tmux nohup jobs bg fg echo printf read test basename dirname realpath readlink " +
    "iptables ufw firewall-cmd nft tcpdump nc nmap base64 md5sum sha256sum shred split csplit jq yq"
  ).split(" "),
);

/**
 * Examples for a query: the command's own page first when a word names it,
 * then examples whose text has every word. Empty query: nothing.
 */
export function searchReference(all: Indexed[], query: string, limit = 80): RefExample[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: { e: Indexed; score: number; i: number }[] = [];
  all.forEach((e, i) => {
    if (!words.every((w) => e.hay.includes(w))) return;
    let score = 0;
    for (const w of words) {
      if (e.page === w) score += 100;
      else if (e.page.startsWith(w)) score += 30;
      else if (e.page.includes(w)) score += 10;
      if (e.text.en.toLowerCase().includes(w) || e.text.ru.toLowerCase().includes(w)) score += 5;
    }
    if (COMMON.has(e.page)) score += 8;
    scored.push({ e, score, i });
  });
  scored.sort((a, b) => b.score - a.score || a.e.page.length - b.e.page.length || a.i - b.i);
  return scored.slice(0, limit).map((s) => s.e);
}
